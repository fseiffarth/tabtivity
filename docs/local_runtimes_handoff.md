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

Done 2026-12-03, in the agent fence, CPU only. The full report is
`docs/context/local_runtimes.md`; read the section of the runtime or CLI you
touch. The raw response bodies (about 90 files) are in the main checkout's
git-ignored `tmp/local-runtimes-phase0/out/fixtures/<runtime>/` (each folder
has a `README.md`); a step that replays one in a test copies it into
`src-tauri/src/services/local_runtime/fixtures/` (never
`lemonade/system_info.json`, which describes the user's machine, and not the
116 KB `v1_models_show_all.json`).

- Agent check (direct wiring, one tool-calling edit, a 4B Qwen): vibe,
  OpenCode and Codex PASS on llama-server, LM Studio and Lemonade. Claude Code
  ran its tool loop over `/v1/messages` on all three; the 4B model's edits were
  wrong (PARTIAL / NOT COMPLETED), which is the model, not the wire. So no
  runtime drops to the generic row, and C3 may start (plan, Phase 3).
- The exact working env, flags and config per CLI: report section 3.1.
  `ollama launch`'s own env and files: section 4.
- A 200 does not prove a route exists: LM Studio answers unknown routes with
  HTTP 200 and an `error` body, and `OPTIONS` succeeds everywhere. A real route
  answers a `{}` POST with 400 on all three runtimes.
- Lemonade: identity from `GET /v1/health`, never `/api/version` (a made-up
  Ollama version). `POST /v1/unload` without `model_name` unloads every model.
- LM Studio: no version over HTTP (identity `GET /lmstudio-greeting`), no
  local-weights marker in REST (so never `Local`), no delete route, a chat on
  an unloaded model loads it with context 8192 (load explicitly).
- llama-server: residency in `GET /models` `status.value`; tool support only in
  `/props?model=`; unload is asynchronous; `DELETE /models?model=` (query
  string, cache models only); listings and props carry absolute paths that must
  not reach a browser.
- Claude Code assumes a 1M-token window for an unknown model name.
- Not measured (no GPU in the fence): 890M placement, tok/s against Ollama.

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

**Commits:** `fbc6fb2f3` Local runtimes A2: runtime tabs in the Models view and sibling blocks in the dropdown; this note in the commit after it.

**What is there (frontend only; no Rust touched)**

- `src/lib/agents/localRuntimes.ts`: invoke wrappers (`listLocalRuntimes`,
  `addLocalRuntime`, `removeLocalRuntime`, `probeLocalRuntime`,
  `probeLocalRuntimeUrl`, `listRuntimeModels`), `RUNTIME_KINDS`,
  `SUGGESTED_ADDRESS` (LM Studio 1234, Lemonade 13305, others none), `kindLabelKey`,
  `runtimeSection(id)` / `runtimeIdOfSection`, `runtimeErrorCode/Detail`
  (prefix before `: `), `errorKey` / `whyKey` (i18n keys for the A1 codes, `null`
  for an unknown code), `knownOf(answer)`, `phaseOfError`.
- `src/stores/localRuntimes.ts`: Zustand list `{runtimes, loaded, refresh, add,
  remove}`. Read when the Models view mounts and on each dropdown reveal; never
  on a timer. `refresh` swallows a failure to an empty list (`loaded` true).
- `stores/modelsOverlay.ts`: `ModelsSection` = `"models"|"ollama"|`runtime:${string}``;
  `resolveModelsSection(section, ids, loaded)` (pure) falls back to `"ollama"`
  once the list is read and the id is gone; `ModelsView` also writes the
  fallback back to the store. A deep link is kept until `loaded`.
- `components/models/RuntimeModelRows.tsx`: `useRuntimeSnapshot(runtime, active,
  withProbe)` (reads on `active && paneVisible`, not for a non-`ok` status;
  returns `{phase, models, resident|null, residentWhy, probe, error, reading,
  refresh}`; phases `loading|up|down|refused|error|unsupported_kind|invalid`),
  `RuntimeLamp`, `phaseSentence`, `phaseDetail`, `NotVerifiedLocal`,
  `RuntimeModelRow`, `RuntimeModelRows({models, resident, layout:"menu"|"panel",
  renderActions})`, `RuntimeModelsBlock({runtime, active, onManage,
  renderActions})`, `runtimeLabel(runtime, t)`.
- `components/models/RuntimePanel.tsx`: `({runtime, active, onRemoved,
  renderActions})`; settings card with status line, address, status, engine and
  model count (probe), Refresh, Remove (`useDialogs().confirmAction`).
- `components/models/AddRuntimeDialog.tsx`: `({onClose, onAdded})`, `DialogShell`
  `project-dialog`; Kind dropdown, address (pre-filled with the kind's suggestion
  only until the user types), optional name, Probe (`probe_local_runtime_url`),
  Add (`add_local_runtime`).
- `ModelsView.tsx`: tabs Local models, Ollama, one per runtime, then an "Add
  runtime..." entry via the new optional `trailing` prop of `ViewSubTabs`
  (`layout/viewBarSlots.tsx`; a plain button inside the tablist, not a `role=tab`).
- `LocalModelsSection` (`ModelsHubSections.tsx`) got `runtimes`, `runtimesActive`,
  `onManageRuntime` (menu layout only); `LocalModelMenu.tsx` passes the store's
  list, `open`, and a door that calls `openOverlay("runtime:<id>")`.
- i18n: key prefix `localRuntime.*` in `en.ts` and de/es/fr/it (the parity test
  `shell/i18n.test.ts` requires every language to cover every English key). Untested ids:
  `localRuntime.panel`, `localRuntime.add`, `localRuntime.block`.
- CSS (small, `styles/header-menus.css`): `.local-model-provider-label`,
  `.local-model-lamp.is-down/.is-warn/.is-unknown`, `.runtime-panel` layout.
- Tests: `src/__tests__/agents/LocalRuntimes.test.tsx` (28).

**Gates.** `scripts/gates-job.sh` ran brand PASS, whitespace PASS, then
`lint-fe` hit the 1800 s `GATES_TIMEOUT` (machine load average ~75 from other
sessions; not a lint finding), so build/vitest were "not run". By hand on the
same tree: `rtk proxy npx eslint` on all my files clean (no new warnings, no
`any`); `npm run build` ok; `npx vitest run --changed` 10324 passed, 1 failed =
`shell/i18n.test.ts` "every language covers every English key" (new keys were
English only), fixed by adding de/es/fr/it and rerun: i18n + UntestedRegistry
18/18 pass. The full `npm run lint` and a final `npm test` were not completed
as a gate run. Not run live.

**Choices where the plan left room**

- The "Ollama" provider sub-label shows only when at least one runtime is saved,
  so a user with no runtimes sees today's dropdown unchanged (decision 1).
- Ollama's sub-label carries a lamp (down when `status === "stopped"`) only when
  Ollama is installed.
- "Add runtime..." is hidden until the first `list_local_runtimes` answer.
- Add does not require a Probe first; Probe never saves.
- The dropdown block reads `list_runtime_models` only (no probe); the panel reads
  models and probe. A failed probe never decides "up": a runtime that lists
  models is up.
- The Models-view "Local models" tab (`layout="overlay"`) does not list runtimes
  (they have their own tabs).

**For later steps**

- B (Load/Unload) and C3 ("Open with ...") plug into `renderActions` of
  `RuntimeModelRows` / `RuntimeModelsBlock` / `RuntimePanel` (called with the
  model and `resident: boolean | null`); the row is `RuntimeModelRow`. Pass it
  from `LocalModelsSection` (`RuntimeModelsBlock`) and `RuntimePanel` (in
  `ModelsView`). A row has a `local-model-load-line` slot for the buttons.
- The block's door pill is `localRuntime.block`; the Add entry and dialog share
  `localRuntime.add`.


## C1 — carrier, vibe, OpenCode, allowlist

**Commits:** `3fff0cce4` Local runtimes C1: the runtime carrier, vibe and
OpenCode on a runtime, the runtime-aware allowlist; this note in the commit
after it.

**What is there (backend only; no TS changed)**

- `src-tauri/src/services/local_runtime/launch.rs` (new): error codes, vibe
  homes, driver-row verdicts, `launch_line` (= `prepare_local_launch` with a
  runtime), `prepare_vibe` (= `prepare_local_agent` with a runtime),
  `plan_spawn` (pure) and `prepare_spawn` / `prepare_spawn_with` (the spawn
  step). Tests in `launch/tests.rs`.
- `local_drivers.rs`: `LocalDriver.runtime: RuntimeWiring` (the per-runtime
  wiring table), `RuntimeApi`, `runtime_launch_spec`, `runtime_launch_line_ok`,
  `vibe_runtime_config`, `opencode_runtime_config`, `VIBE_RUNTIME_NEEDS`, the
  `WHY_*` row codes. `vibe_local_config` output is byte-for-byte unchanged (now
  built through named-provider helpers).
- `local_runtime/mod.rs`: `runtime_in_raw` (raw-JSON twin of `runtime_for_in`),
  `saved_in(state_dir, id)` (the sidecar's check), `kind_name`,
  `RuntimeRecord::display_name`.
- `terminal/mod.rs`: `PtyOptions.local_runtime: Option<String>`.
- `launch_prep::prepare`: the spawn step right after the privacy gate; the
  OpenCode inline config is the runtime's (merged with the lanes' MCP) for a
  runtime tab, and `opencode_loaded_models_config` is never called for one.
- `agent_privacy`: `gate_with` refuses any spawn with a runtime id in a locked
  project before `vet` (also when `is_agent` is false); `Probe.runtime_name`
  (new field); `local_vibe_launch` returns `None` when `local_runtime` is set;
  `vibe_args_ok` is `pub(crate)`.
- `agent_api_keys::is_local_model` is true for a runtime tab (no key injection).
- `terminal_service::local_launch_ok(launch, cmd, runtime_saved)` and
  `keep_valid_local_launch_with`; `discovery.rs` passes
  `local_runtime::saved_in(state_dir, id)` (one-line change in the gate only).
- `commands/ollama.rs`: `list_local_drivers(model, runtime_id)`,
  `prepare_local_launch(agent, model, runtime_id)`,
  `prepare_local_agent(model, runtime_id)`; `LocalDriverInfo.reason`.
  No new commands, so no `command_class` / `commandClasses.ts` change;
  `MODEL_ARG` rows unchanged.

**JSON keys C3 sends**

- Spawn: `PtyOptions` key **`local_runtime`** (snake case, like `local_model`):
  the runtime id string. Also send `local_model: true` and the host-bound uid
  as for Ollama tabs (the backend forces `local_model` on anyway; a container
  project's runtime tab needs `host_bound_uid` or it is refused as `local_runtime_not_here`).
- vibe tab: env `<APP>_LOCAL_MODEL` = the model **is required** (the backend
  reads the model from it; `VIBE_ACTIVE_MODEL`, if sent, must be its alias).
  `VIBE_HOME` from the renderer is ignored and replaced; every renderer
  `VIBE_*` is dropped. `cmd: "vibe"`, args `[]`, `--continue` or `--resume <uuid>`.
- OpenCode tab: `cmd: "opencode"`, args `["--model", "<runtimeId>/<model>"]`
  (+ the resume tail the restore adds; a second `--model`/`-m` refuses).
- Persisted: `localLaunch.runtimeId` (string; `null`/absent = Ollama).
- Commands: `invoke("list_local_drivers", { model, runtimeId })`,
  `invoke("prepare_local_launch", { agent, model, runtimeId })`,
  `invoke("prepare_local_agent", { model, runtimeId })` (returns
  `{ vibe_home, alias }` as before).
- `LocalDriverInfo` gains `reason?: string` (only on runtime rows). With a
  `runtimeId`, the list is every `LOCAL_DRIVERS` row **plus a `vibe` row
  (`label: "Mistral (vibe)"`) last**. Reason codes: `not_offered_on_runtime`,
  `not_wired_yet`, `not_installed`, `needs_chat_api`, `needs_responses_api`,
  `needs_messages_api`, `model_lacks_tools`, or the runtime's error/unsupported
  code (`not_running`, `local_runtime_listener_refused`, `local_runtime_unknown`,
  `local_runtime_server_refused`, `local_runtime_invalid`, …): an unknown id, a
  server or a runtime that does not answer leaves every row unavailable with it.

**Accepted launch forms (verbatim; `runtime_launch_line_ok`)**

- OpenCode: `cmd == "opencode"`, `args == ["--model", "<runtime id>/<model>"]`.
- Nothing else in this step. Never a URL (`://`) in `cmd` or any arg; the id
  must pass `local_runtime::id_ok`, the model `model_name_ok`.
- vibe has no launch line (like Ollama's vibe); its spawn form is checked by
  `plan_spawn` (above).

**Driver table shape for C2** (`LocalDriver.runtime`):
`RuntimeWiring::{NotOffered, NotWired, Direct { bin, args, needs: RuntimeApi }}`,
`{runtime}`/`{model}` placeholders in `args`. Today: opencode `Direct { "opencode",
["--model", "{runtime}/{model}"], Chat }`; claude, codex `NotWired`; pi, droid,
openclaw, cline `NotOffered`. C2: set claude/codex to `Direct` (e.g. claude
`["--model", "{model}"]` needs `Messages`; codex `["-c", "model_provider=\"{runtime}\"", "-m", "{model}"]`
needs `Responses`), then add their arms in `launch::plan_spawn` (today the
`Direct` arm parses OpenCode's `--model <id>/<m>` only and refuses any other
driver id) and their env/config in `prepare_spawn_with`; remove the
`#[allow(dead_code)]` on `RuntimeApi`. Allowlist, row verdicts and
`launch_line` follow the table without change.

**Refusal strings / codes** (prefix, then `": "` and English detail)

- `local_runtime_server_refused` (spawn, and the three commands with a
  `runtimeId` on a server), `local_runtime_unknown` (removed / never saved:
  C3's "runtime removed" state), `local_runtime_invalid`,
  `local_runtime_unsupported_kind` (from `runtime_for`).
- `local_runtime_launch_refused`: not a runtime launch (assistant, Host
  session, login PTY, URL in argv, unknown CLI, vibe flags, vibe tab naming no
  model or a disagreeing alias, OpenCode not `--model <id>/<m>`, second model).
- `local_runtime_not_here`: would run on another machine (worker host, remote
  project without `local_only`) or in the project's container.
- `local_runtime_driver_not_offered`, `local_runtime_driver_not_wired`,
  `local_runtime_invalid_model`, `local_runtime_api_missing`,
  `local_runtime_model_lacks_tools`, `local_runtime_model_not_listed`.
- Locked project: `Local models only: "<project>" is set to Local models only,
  so the runtime "<name>" is not Ollama, and only an agent on a local Ollama
  model may start here: other local runtimes are not offered in such a project
  yet. Switch it off …` (`this tab's runtime` when the id is not saved).

**Choices where the plan left room**

- vibe home leaf `vibe_local/<id>.<alias>` with `/` in the alias written `~`:
  the fence mounts a `VIBE_HOME` only as a direct child of `vibe_local`, and a
  nested home would sit inside another model's. Shared by every scope (like
  Ollama's `vibe_local/<alias>`), not keyed by scope — the plan's frontend
  bullet says "keyed by scope and runtime", decision 7 and my brief say
  `<id>.<alias>`; see Flagged.
- The spawn rewrites the vibe config from the saved record every time (the
  address of that moment), and `prepare_local_agent` writes it too (so the
  renderer gets the path). vibe's tools stay on unless the runtime positively
  says the model has none.
- OpenCode `limit` = `{context: <reported window>, output: min(8192, window/4)}`,
  omitted when the runtime reports no window (generic servers mostly do not;
  llama-server's listing reports the trained maximum until B).
- `prepare_local_launch`/`prepare_local_agent` with a runtime check that the
  runtime lists the model and serves the API (4 POSTs of `{}`); the spawn does
  not (a down runtime still spawns, like Ollama).
- A runtime tab is refused in a locked project even when it says it is no
  agent (`agent: false`); outside locked projects the spawn step refuses any
  CLI but vibe/OpenCode.

**Gotchas for the next steps**

- The OpenCode arm of `plan_spawn` is OpenCode-specific (`driver.id !=
  "opencode"` refuses); C2 must add its own arms.
- `launch_prep`'s Ollama OpenCode branch is skipped whenever `runtime_spawn`
  is `Some`; a runtime vibe tab gets no OpenCode config.
- `Probe` gained a field: any new `Probe { … }` needs `runtime_name`.
- Ollama vibe homes of a model whose name has a `/` are nested
  (`vibe_local/hf.co/x/y-q4`) and so are never mounted by the fence's
  `local_model_home`; pre-existing, not changed (Flagged).

**Gates** (`scripts/gates.sh` on the uncommitted tree, 33 files): brand,
whitespace, clippy (workspace, all targets), clippy-dlib, clippy-dmn, `cargo
test -p tabtivity -p app-serverd`, test-dlib — all PASS (frontend gates
skipped: no frontend change; the `brand` gate is green again here). The
touched modules (`local_runtime`, `agent_privacy`, `terminal_service`,
`mobile_control::discovery`, `root_mcp::tests`, `launch_prep`,
`commands::ollama`, `local_drivers`): 527 passed, 3 ignored.
`commandClasses.ts` unchanged (no new command; its currency test passed).

## B — native adapters

**Commits:** `cc64868c9` Local runtimes B: native adapters for llama-server, LM Studio and Lemonade, sound route probe, load/unload commands and row controls; this note in the commit after it.

**What is there** (`src-tauri/src/services/local_runtime/`; detail of what a
reader would not expect: `docs/context/local_runtimes.md`, "Native adapters")

- `runtime_of` picks `LlamaServer`, `LmStudio`, `Lemonade` for their kinds;
  `OpenAiCompat` stays the generic kind. `native.rs` = shared plumbing
  (`judge`: status + body, `{"error":…}` on a 200 is an error; `identity`;
  `check_model`: empty -> `local_runtime_model_required`, unlisted shape ->
  `local_runtime_model_not_listed`; `settle_err`).
- **Trait additions (A1's seam, defaults keep Ollama and the generic kind
  unchanged):** `can_load()` (does load/unload work here, no side effect;
  default `no_load_api`, Ollama `ollama_own_commands`) and `models_snapshot()`
  (default = list + resident + can_load; the native kinds answer from one
  listing). `ModelList` (`list_runtime_models`) gained `load: Answer<()>`;
  TS `RuntimeModelList.load`.
- **A1's probe fixed** (`openai_compat::judge_answer(status, body)` replaces
  `judge_status`; `probe_routes` shared by all kinds): a body saying
  "Unexpected endpoint" is absent whatever the status (LM Studio answers a
  missing route 200); 404/405/501 absent; 400/422 present; a 2xx is present
  only as a JSON object without `error`; else unknown. The generic kind's
  listing also rejects a 200 `{"error":…}`. Native kinds use the same probe
  (every route asked, none stated from memory). Tests replay the recorded 400,
  404, 200-error bodies of all three servers.
- **llama-server:** identity `GET /props` (`build_info` + `default_generation_settings`;
  version = build id); listing `GET /v1/models` (identical to `/models`);
  residency `status.value == loaded`; abilities from `/props?model=<id>` only
  while loaded, else `Unsupported(model_not_loaded)`; load/unload `POST
  /models/load|unload {"model"}` then poll the listing (180 polls / 15 polls,
  1 s apart, `Settle`), `local_runtime_not_settled` if the state did not
  arrive, `local_runtime_load_failed` on `status.failed`; non-router (`role`
  not `router`): lists and chats, load/unload `Unsupported(not_router)`,
  residency `Unsupported(no_residency_api)`, locality `Unsupported`. Locality
  `Local` = `/props` identified AND `source` in `models_dir`/`cache`. No context
  is sent on load (the router's `-c`/`-np` decide; step D's start must pass
  `-c`, `-np 1`).
- **LM Studio:** identity `GET /lmstudio-greeting` (no version, `version:
  None`); listing `GET /api/v1/models` (`key`; embedding models hidden;
  tools/vision from `capabilities`, `reasoning` only as a positive); load `POST
  /api/v1/models/load {"model","context_length","parallel":1,"echo_load_config":false}`
  (blocking, 300 s read); unload `POST /api/v1/models/unload {"instance_id"}` for
  each instance the listing names (nothing sent when none is loaded); locality
  always `Unsupported(locality_unattested)`, no request. delete
  `Unsupported(no_delete_api)` (there is none).
- **Lemonade:** identity `GET /v1/health` (`status ok` + `version` +
  `websocket_port`/`all_models_loaded`), never `/api/version` (a test checks the
  fake route is not requested); listing `GET /v1/models` (downloaded `chat`
  models only; `size` GiB -> bytes); residency + loaded `ctx_size` from health
  `all_models_loaded[]` (the `device` field is not read: no consumer, no
  CPU/GPU wording); load `POST /v1/load {"model_name","ctx_size"}` (`ctx_size`
  only for `recipe == llamacpp`); unload `POST /v1/unload {"model_name"}`, empty
  name refused before any request, only sent when health says loaded, answer
  must echo the name; locality `Local` = health identified AND `downloaded` AND
  `source` in huggingface/modelscope/extra_models_dir/local_path/local_upload AND
  no `cloud_provider` AND required checkpoints present (none listed =
  `Unsupported`).
- **Load context chosen:** `load_context(trained_max) = min(32768, trained_max)`
  (32768 = Ollama's own auto pick `spawned_context_length` below 24 GiB VRAM; not
  the `ollama_context_length` setting, which is Ollama's). Reported: LM Studio
  and Lemonade only; llama-server has none.
- **Commands** (`commands/local_runtime.rs`, `admin`, async over
  `try_blocking`, refuse on a server first, rows in `command_class`, in
  `generate_handler!`, `commandClasses.ts` regenerated, no `MODEL_ARG`):
  `load_runtime_model(id, model)`, `unload_runtime_model(id, model)` ->
  `Answer<()>`: `{state:"known",value:null}` or `{state:"unsupported",value:<why>}`
  (`not_router`, `no_load_api`, ...). Errors (prefix): `local_runtime_not_settled`,
  `local_runtime_load_failed`, `local_runtime_model_required`,
  `local_runtime_model_not_listed`, `local_runtime_bad_response: HTTP <n>[ (<token>)]`,
  `not_running`, `local_runtime_listener_refused`. New why codes:
  `model_not_loaded`, `not_router`, `not_built_yet`.
- **Frontend:** `loadRuntimeModel` / `unloadRuntimeModel` in
  `lib/agents/localRuntimes.ts`; `components/models/RuntimeLoadControls.tsx`
  (`useRuntimeLoadControls` -> a `renderActions` that draws Load/Unload and then
  the caller's `extra`, i.e. C3's slot stays free); used by `RuntimeModelsBlock`
  (dropdown) and `RuntimePanel` (tab). State (busy per model, last failure) lives
  in the surface; every attempt, failed or not, ends with `snap.refresh()`.
  Disabled button with the runtime's reason (`whyKey`) when `load` is
  unsupported. `LocalModelMenu.tsx` itself needed no change: it already renders
  the runtime blocks (`ModelsHubSections` -> `RuntimeModelsBlock`), which now
  carry the controls. Untested id `localRuntime.loadControls`.

**For step D (pull / delete / start / stop):** `pull` and `delete` return
`Unsupported(not_built_yet)` in all three native kinds, each with a comment
naming the route (llama-server `POST /models` + `GET /models/sse`, `DELETE
/models?model=` query string, cache models only; LM Studio `POST
/api/v1/models/download` + status poll, no delete; Lemonade `POST /v1/pull` +
`GET /v1/downloads`, `POST /v1/delete`). Use `native::send`/`get` and
`check_model`. D starting a llama-server router must pass `-c` and `-np 1`.

**For C2/C3:** LM Studio JIT-loads an unloaded model at 8192 when a chat names
it, so an agent tab on an unloaded LM Studio model should be preceded by
`load_runtime_model` (not wired here). `capabilities().context_length` is absent
for an unloaded model on all three (never the trained maximum).

**Gotchas**

- A `Known` answer from `load` means the model is loaded (llama-server polled);
  a blocking `read` cut off becomes `local_runtime_not_settled`, so a long LM
  Studio/Lemonade load past 300 s reports not-settled while it may still finish.
- `serde_json` key order is alphabetical (no `preserve_order`): the Lemonade
  load body is `{"ctx_size":..,"model_name":..}`.
- `Server`/`reply` in `native_tests.rs` are the test harness (`test_http`).

**Gates.** `scripts/gates.sh` stops at `brand`: `local_runtime/launch.rs`
lines ~304 and ~327 (C1's commit) spell the app name in two refusal strings, so
no later gate ran through it. By hand on the same tree: `git diff --check`
clean; `npx eslint src` 0 errors / 29 warnings (none in my files); `npm run
build` ok; `npx vitest run --changed` 1016 files, 10333 passed (includes the 35
in `LocalRuntimes.test.tsx`); `cargo clippy --workspace --all-targets`, the
`--no-default-features --lib` and the `app-serverd` variants clean with `-D
warnings`; `cargo test -p tabtivity -p app-serverd` 6823 + 144 + 41 + 1 passed;
daemon build `cargo test -p tabtivity --no-default-features --lib --test
server_secrets` 6614 + 1 passed; `local_runtime` 72 passed (31 new in
`native_tests.rs`, 1 reworked). Not run live; nothing started.

## C2 — Claude + Codex

**Commits:** `341298098` Local runtimes C2: Claude Code and Codex on a
runtime; this note in the commit after it. Backend only; no TS changed, no new
command (no `command_class`/`commandClasses.ts`/`MODEL_ARG` change).

**What is there**

- `local_drivers.rs`: claude/codex rows are `RuntimeWiring::Direct`
  (`NotWired` stays, unused, `#[allow(dead_code)]`; `RuntimeApi`'s allow is
  gone). `runtime_launch_line_ok` = spec prefix + `runtime_session_tail_ok`.
  `claude_runtime_env(base_url, model, context)` (pure, the whole env block),
  `claude_runtime_env_dropped` (renderer keys dropped),
  `claude_runtime_inherited_emptied` (the app's own inherited keys emptied).
- `local_runtime/launch.rs`: `SpawnPlan::{Claude, Codex}`, `plan_direct`,
  `CodexRuntime`, `RuntimeSpawn.codex`, `scrub_codex_env`.
- `agent_home.rs`: `place_codex_runtime(home, codex, saved)` (under the home
  lock), `with_codex_runtime_provider` (pure, toml_edit),
  `codex_runtime_catalog_rel`.
- `launch_prep.rs`: `place_codex_runtime` after `prepare_agent_home` in the
  Fenced and `NotApplicable{platform}` arms (refused with
  `local_runtime_not_here` if neither ran); the local-Claude timeouts for a
  runtime Claude tab; no `--remote-control` when `local_runtime` is set.

**Accepted launch forms (verbatim; `runtime_launch_line_ok`, `plan_spawn`)**

- Claude Code: `cmd == "claude"` (plain name, no path), `args ==
  ["--model", "<model>"]`, or that + `["--session-id", "<uuid>"]`, or that +
  `["--resume", "<uuid>"]` (`is_uuid_shaped`). Nothing else: no `--`, no
  `-m`, no second model, no `--permission-mode` (the resolver adds that after
  the check on a resume), no `--continue`.
- Codex: `cmd == "codex"`, `args == ["-c", "model_provider=\"<runtime id>\"",
  "--model", "<model>"]` exactly (long `--model`; Phase 0 ran `-m`). No tail:
  Codex stays unkeyed.
- OpenCode unchanged. Never a URL in `cmd`/args; id `id_ok`, model
  `model_name_ok`. `identify_local_launch`/`local_launch_line_ok` are `None`/false
  for every one of these (tested).
- Added by the spawn after the check (never persisted, never sent): Claude's
  resolver may turn `--session-id u` into `--resume u` and add
  `--permission-mode`; launch_prep adds `--name`; Codex gets
  `-c model_catalog_json="<visible home>/.codex/runtime-catalogs/<id>.<alias>.json"`.

**Claude env block** (`claude_runtime_env`, set in `prepare_spawn_with`;
renderer `ANTHROPIC_*`, `CLAUDE_CODE_*`, `CLAUDE_CONFIG_DIR`, proxy and
`NO_PROXY` keys dropped first, not merged)

- `ANTHROPIC_BASE_URL=<record root>` (no `/v1`), `ANTHROPIC_AUTH_TOKEN=placeholder`,
  `ANTHROPIC_API_KEY` set to the empty string.
- `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU,FABLE}_MODEL`,
  `CLAUDE_CODE_SUBAGENT_MODEL` = `<model>`.
- Every `CLAUDE_UNPINNED_ENV` entry `""` (the proxies, `ANTHROPIC_UNIX_SOCKET`,
  `CLAUDE_CODE_USE_*`); `NO_PROXY`/`no_proxy=127.0.0.1,localhost,::1`.
- `ollama launch claude` parity (context doc 4.1):
  `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, `CLAUDE_CODE_AUTO_MODE_SERVER=0`,
  `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`, `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`,
  `CLAUDE_CODE_TOTAL_TOKENS_REMINDER=off`, `DISABLE_ERROR_REPORTING=1`,
  `DISABLE_FEEDBACK_COMMAND=1`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`.
- Phase 0's run, not Ollama's: `DISABLE_TELEMETRY=1`,
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.
- `CLAUDE_CODE_MAX_CONTEXT_TOKENS=<window>` only when `capabilities()` reports
  `context_length` (documented: for an id Claude Code does not recognize, it
  otherwise assumes 1M). Absent → not set, never guessed.
- `API_TIMEOUT_MS`, … (`LOCAL_CLAUDE_TIMEOUT_ENV`, 1800000) via
  `add_local_claude_timeouts` in launch_prep (a user's own value wins).
- The app process's inherited `ANTHROPIC_*` not in the block and
  `CLAUDE_CODE_OAUTH_TOKEN[_FILE_DESCRIPTOR]` are set to `""`.
- Versus `ollama launch`: + `ANTHROPIC_MODEL`, FABLE, the emptied proxies,
  `NO_PROXY`, telemetry/nonessential, timeouts, context window. Not the
  `allowedProviders` managed settings (that file is for locked projects, where
  runtime tabs are refused).

**Codex block and catalog**

- `<local-model home>/.codex/config.toml`: `[model_providers.<runtime id>]`
  with exactly `name = "<display name>"`, `base_url = "<root>/v1"`,
  `wire_api = "responses"` (no `env_key`, no `oss_provider`). Edited in place
  after the home's preparation (agent_global merge + hooks), so it has the last
  word; any other key in the block is removed; a dotted/inline spelling is
  replaced by a table; every other `rt-…` block whose runtime `runtime_for`
  no longer finds is dropped (an old id never keeps an old address); unparsable
  file → `.unreadable` aside, started over, hooks re-registered.
- Catalog: `<home>/.codex/runtime-catalogs/<runtime id>.<alias with / → ~>.json`,
  `local_catalog_json(model, caps.thinking, caps.context_length,
  caps.vision == Some(true))`. Named on argv as the process sees it (Linux:
  the user's home path, the fence binds the home there; else the home).
- Merge: the layer's own provider block is taken out and put back after ours
  on the second spawn (one swap, same meaning); from then on byte-identical,
  hooks never move or double (`a_codex_runtime_block_survives_the_global_merge_across_two_spawns`).
- Renderer `CODEX_*`/`OPENAI_*` env dropped.

**Refusal codes** (C1's, plus where C2 hits them)

- `local_runtime_launch_refused`: Claude/Codex line not exactly the form
  above, a program path, Ollama's launcher with a runtime id.
- `local_runtime_invalid_model`: model fails `model_name_ok`, or the env
  block cannot be built.
- `local_runtime_not_here`: worker host, remote project without `local_only`,
  container, or a Codex runtime tab that reached no local home arm.
- `local_runtime_server_refused`, `local_runtime_unknown` (restored tab whose
  runtime is gone), `local_runtime_driver_not_offered` (pi, droid, openclaw,
  cline). `local_runtime_driver_not_wired` is no longer reached.
- At prepare: `local_runtime_api_missing` (Claude needs `/v1/messages`,
  Codex `/v1/responses`; unknown withholds), `local_runtime_model_not_listed`,
  `local_runtime_model_lacks_tools`. Row reasons `needs_messages_api` /
  `needs_responses_api`.
- Codex placement failure: `Codex on a local runtime: <io error>`.
- Locked project: C1's `Local models only: …` refusal, tested for all four
  Claude/Codex forms.

**C3 contract**

- `invoke("prepare_local_launch", { agent: "claude"|"codex", model, runtimeId })`
  returns `{ cmd, args }` = the forms above (no session tail). `prepare_local_agent`
  is vibe-only (it takes no agent).
- Spawn: `cmd`/`args` as returned; Claude adds `["--session-id", <uuid>]`
  for a new tab (the `RESUMABLE_AGENTS.claude` tail). `local_runtime: <id>`,
  `local_model: true`. No env needed or kept.
- Persist `localLaunch = { driver, model, args: <returned args>, runtimeId }`.
  Restore: `resumeArgsOf` → `[...args, "--resume", <sessionId>]` for Claude
  (accepted); Codex restores as the plain line (unkeyed, a fresh session).
- Load before launch: `prepare_local_launch` does not load. Before opening a
  Claude/Codex/OpenCode/vibe tab on a runtime whose model is not resident and
  whose `load` is supported, C3 calls `load_runtime_model` and waits for it
  (LM Studio otherwise JIT-loads at 8192, and the spawn reads the window from
  `capabilities()`, absent for an unloaded model). If load is unsupported or
  fails, open anyway (the window is then unnamed).

**Choices where the plan left room**

- `--model` for Codex (the brief), not Phase 0's `-m`.
- The catalog rides argv as a path (`-c model_catalog_json=…`) after the
  check, since a top-level key in the shared home config would hit every Codex
  tab there, Ollama's included.
- `CLAUDE_CODE_MAX_CONTEXT_TOKENS` used; `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT`
  and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` not.
- `ANTHROPIC_MODEL` and `ANTHROPIC_DEFAULT_FABLE_MODEL` set although
  `ollama launch` does not (the `fable` alias would otherwise name a cloud id).
- Runtime Claude/Codex tabs get MCP lanes as an ordinary `Caller::Agent`
  (both have MCP wiring, so not `unwired_local_model`), never `LocalModel`,
  as C1's OpenCode.

**Gotchas for the next steps**

- The spawn does not re-probe endpoints or the listing (like C1); a runtime
  that stopped serving `/v1/messages` still spawns.
- `prepare_spawn` runs before every other step; anything later that adds
  `ANTHROPIC_*` would not be dropped (nothing does today).

**Gates** (`scripts/gates-job.sh`, uncommitted tree): brand, whitespace,
clippy, clippy-dlib, clippy-dmn, `cargo test -p tabtivity -p app-serverd`,
test-dlib all PASS; frontend gates skipped (no frontend change). The touched
modules (`local_drivers`, `launch_prep`, `agent_session`, `agent_privacy`,
`terminal_service`, `commands::ollama`, `agent_home`, `local_runtime`,
`agent_global`, `mobile_control::discovery`): 607 run, 603 passed, 4 ignored.
Not run live; nothing started.

## Review of C1 + C2

**Commits:** `13525988c` Local runtimes: review fixes for C1 + C2 (+ this section).

**Gate result:** `scripts/gates-job.sh` on the uncommitted tree, all selected
gates passed: brand, whitespace, clippy (workspace, no-default-features lib,
daemon), `cargo test -p tabtivity -p app-serverd`, the daemon-build test.
Frontend gates skipped (no frontend change). By hand, the touched modules
(`local_runtime agent_home mobile_control terminal_service local_drivers`):
863 passed, 2 ignored. Each new test was checked to fail with its fix taken out.
Not run live.

**F1, confirmed (High for Claude): a runtime tab started with no window ran
without its runtime.** The phone's headless path builds `PtyOptions` from the
record with `local_runtime: None`, so a closed runtime Claude tab came back as
`claude --resume <id>` in the local-model home (the shared login, the cloud),
Codex on its saved argv with no provider block, OpenCode as `--continue` with
no provider; `--remote-control` was then not excluded either. Discovery listed
such a tab through the resumable rule after its runtime was removed.
- `headless::options_for`: a record that names a runtime (`localRuntime`,
  `localLaunch.runtimeId`, or an odd/conflicting value of either) is
  `NotAttachable`. That covers `closed_tabs`, `reopen_tab` (checked before the
  record moves), the undo-clear `Relaunch` (before the kill) and the scheduler.
  Shared reader: `terminal_service::record_runtime` (+ `LOCAL_RUNTIME_KEY`).
- `discovery`: `SavedTab.local_runtime`; a tab naming a runtime is eligible only
  through `runtime_tab_eligible` (a `local_agent`, the runtime saved, its line
  naming that same runtime and passing `local_launch_ok`, or a resumable `vibe`
  with no line); conflicting ids are never listed.
- Tests: `headless::tests::a_runtime_tab_is_never_started_without_a_window`,
  `discovery::tests::a_keyed_runtime_tab_vanishes_with_its_runtime`.
- Part 3 (refuse `local_model` + `claude` with no runtime in `launch_prep`):
  **not added.** A legitimate path produces it: the assistant's local Claude
  profile (`assistant_gate`, `AssistantCli::ClaudeLocal`: `cmd = "claude"`,
  `local_model = true`, no runtime). `codex` (Ollama's direct fallback) and
  `opencode` (Ollama's direct form, the assistant's `OpenCodeLocal`) are
  legitimate too. No refusal added for any of the three.
- Part 4 (headless reopen of an Ollama launcher tab): **not fixed**, see Flagged.

**F2, refuted by measurement** (`docs/context/local_runtimes.md` §8: the
`-c model_provider` override wins; a top-level `profile` stops Codex). Residual
fix: `agent_home::with_codex_runtime_provider` drops a top-level `profile` key
(and the read-back checks it is gone), so an agent-written key can no longer
stop the tab. No argv added. Test:
`agent_home::tests::a_top_level_codex_profile_key_is_dropped_with_the_block`.

**F3, confirmed (Low):** `agent_home::place_codex_runtime_in` read the
agent-writable config and catalog uncapped. Both now `read_capped` 16 MiB
(`CODEX_RUNTIME_READ_CAP`). A config over the cap takes the unparsable path
(moved aside to `.unreadable`, started over with the block and the hooks): its
content cannot be edited in place without reading it. A catalog over the cap is
rewritten. Test:
`agent_home::tests::a_codex_runtime_config_or_catalog_over_the_cap_is_not_read_whole`.

**F4, confirmed (hardening):** `local_runtime::launch::plan_spawn`. Runtime
OpenCode must be the plain `opencode` and Mistral the plain `vibe` (as
`plan_direct` does for Claude and Codex). The line check gets the real
`opts.cmd`. After OpenCode's `--model <id>/<m>`, only an exact tail is accepted
(`opencode_restore_tail_ok`): nothing, `--continue` (the frontend's
`RESUMABLE_AGENTS` restore, C3), or `--session <ses_…>`. The spawn's own
additions (`opencode_session::resolve`, `v2_launch_args`) come after the check.
The dead `driver.id != "opencode"` test is gone. Tests:
`launch::tests::the_spawn_plan_refuses_what_is_not_a_runtime_launch` extended.
- Refused: an absolute `opencode` or `vibe`, `opencode.sh`, `vibe.sh`, a
  `--hostname/--port` tail, a positional folder, `--prompt`, a bad session id.
- Passing: `--continue` and `--session ses_1` for OpenCode, `--continue` for
  Mistral.
- No frontend change was needed.

**F5, confirmed (Low):** `launch::vibe_home_leaf` built the leaf from the alias
(`:` → `-`), so `a:b` and `a-b` shared a vibe home and a Codex catalog. It now
maps the raw name `/` → `~` and `:` → `+`. Neither character is a model-name
character, and both are plain in a folder name on every OS and in the fence's
mounts. The doc comments are fixed (`launch.rs`, `agent_home.rs`,
`commands/ollama.rs`, `docs/context/local_runtimes.md`, filemap). Nothing is
migrated: the feature has not shipped. Test:
`launch::tests::every_model_name_gets_its_own_runtime_leaf`; the leaf
expectations in two existing tests changed (`rt-abcd1234.qwen3+8b`). This
changes only the spelling of the user's answered "`vibe_local/<id>.<alias>`,
shared across scopes": the home is still shared across scopes.

**Also:** the `prepare_spawn_with` comment no longer says the local-model home
has no logins. It holds the shared logins; the runtime wiring keeps the tab off
the cloud.

**Flagged for user (from this review, not changed):**
- **N1:** a runtime Claude tab is wired by process env only. A project
  `.claude/settings*.json` `env` block, and the home's settings re-read
  mid-session, outrank process env. Nothing on the runtime path counters this:
  no managed-settings pin, no `--setting-sources`, and the allowlist forbids
  extra flags. Unlocked Ollama Claude tabs behave the same. The plan keeps the
  pin for locked projects, where runtime tabs are refused.
- **N2:** in the root console, runtime Claude, Codex and OpenCode tabs get the
  root lane as `Caller::Agent`; runtime vibe gets none. `ollama launch
  claude`/`codex` root tabs get none, and Ollama's direct OpenCode already
  gets `Caller::Agent` today.
- **Proxies:** the Claude block empties the proxy variables. OpenCode, vibe and
  Codex keep an inherited `HTTP(S)_PROXY`. Whether each one skips the proxy for
  loopback was not measured.
- The phone cannot reopen, relaunch or restart a runtime tab while no desktop
  window is open (the F1 fix refuses it). It can still attach to a live one.
- Pre-existing, not fixed: a headless reopen of a keyed Ollama launcher tab
  (`cmd "ollama"`, `sessionId`) replaces its args with
  `resume_args("ollama", uid)`, which is empty, so a bare `ollama` starts. The
  frontend rebuilds `[...localLaunch.args, ...localSessionTail]` instead. The
  runtime guard does not cover it. The fix is to rebuild that line in
  `reopen_tab`, or to refuse such a record there.
- A runtime vibe leaf `<id>.<model>` could equal an Ollama home only for an
  Ollama model literally named `<that runtime id>.<model>`. Case-insensitive
  filesystems (macOS, Windows) fold `Qwen`/`qwen` into one folder, as they do
  for Ollama's homes.

## C3 — frontend wiring

**Commits:** `f7bd4c5a9` Local runtimes C3: Open with … fly-out, runtime tabs, persistence, removed-runtime pane (+ this section).

**Gate result:** `scripts/gates-job.sh` all selected gates passed: brand, whitespace, lint-fe (0 errors), build (tsc 7 + bundles), vitest `--changed`; Rust gates skipped (no Rust change). By hand, vitest over `agents tabs terminal shell projects mobile cockpit`: 798 files, 7974 tests, all passing. Not run live.

**What exists**

- `components/models/RuntimeOpenWith.tsx` (new): `useRuntimeOpenWith(runtime, snap, layout, label, extra)`
  returns a `RuntimeRowActions`; `RuntimeModelsBlock` (dropdown, layout `menu`) and
  `RuntimePanel` (Models-view tab, layout `panel`) compose it in front of
  `useRuntimeLoadControls`, so the fly-out sits beside Load/Unload on every
  runtime model row. Shared frame: `ContextMenuPortal keepBelow` +
  `.tab-new-menu` items (copy of `CockpitRoster`'s view menu); no custom
  backdrop or z-index. `listLocalDrivers(model, runtimeId)` is read when it opens,
  once per opening. Unavailable rows are disabled, with the reason as the
  `title` and as a hint line under the row (`localRuntime.open.why.*`, a
  runtime's own `localRuntime.err.*` / `localRuntime.why.*` codes through
  `driverReasonKey`). Pi, Cline, Droid and OpenClaw say they run on Ollama only
  for now (`not_offered_on_runtime`). `heavy_harness` cautions as in the + menu.
  A down runtime has no rows (A2), so no fly-out; nothing starts a runtime.
- `lib/agents/runtimeOpen.ts` (new): `openModelOnRuntime` (spec through
  `vibeLocalTabSpec` / `localLaunchTabSpec` with a `RuntimeTarget`, then
  `addTabToScope(currentScope)`), `scopeStartDir` (project folder, root dir, box
  member or box folder), `VIBE_DRIVER_ID`. The Models view closes after a pick.
- `lib/agents/localTabSpec.ts`: both builders take an optional
  `runtime?: RuntimeTarget {id, label?, resident?, load?}` (a superset of the
  plan's "optional runtimeId"). With it: no `ensure_ollama_running`, `runtimeId`
  on `prepare_local_launch` / `prepare_local_agent`, `loadBeforeLaunch` after
  prepare (only when `resident === false` and `load.state === "known"`; a
  failing load opens anyway), `localRuntime` on the tab, `localLaunch.runtimeId`,
  label `model · driver · runtime`. Claude is keyed with a plain
  `[...args, "--session-id", uuid]` (`tabKinds.runtimeSessionTail`); the saved
  line stays `args`. Codex is unkeyed. Without a runtime, byte-for-byte as before.
- Tab types and persistence: `LocalLaunch.runtimeId?`, `TabEntry.localRuntime?`,
  `SavedTabEntry.localRuntime?`; `toSavedTabEntry` saves it, `restoreSavedTab`
  reads `localLaunch.runtimeId ?? localRuntime` for a `local_agent` tab (string,
  1..128 chars), `isSavedTabEntry` checks it is a string. Old layouts have neither
  field and restore unchanged. The top-level field exists because Mistral has no
  launch line and because the backend drops a `localLaunch` whose runtime was
  removed (it keeps the unknown key in `extra`).
- Resume: `resumeArgsOf` already gave `[...launch, "--resume", id]` for a tab with
  `cmd "claude"`; `localDriverKeyed` was already true for claude; the keyed test
  in `localLaunchTabSpec` and `agentReader.readerAgent` (Chat reads a keyed
  `cmd "claude"` local tab) were widened. Codex on a runtime resumes nothing.
  Mistral resumes with `--continue`, as on Ollama.
- Spawn: `tabTerminalSpawn` / `terminalSpawnKey` carry `localRuntime` (only for
  `local_agent`); `TerminalView.tsx` has the prop, the key input, the dependency
  and `local_runtime: localRuntime` next to `local_model` in the spawn opts.
- "Runtime removed": `components/tabs/RuntimeGate.tsx`, used by `TabPane` for a
  tab with `localRuntime` (not for a popout's attach-only view). It mounts the
  terminal only once `useLocalRuntimesStore` lists the runtime (reads the list
  if nobody has), shows a card (`localRuntime.removed.*`) otherwise, and latches
  once passed so a removal while the tab runs does not unmount a live PTY.
- Root console: `root_excluded_models` entries `<runtimeId>/<model>`
  (`localRuntimes.rootExcludedEntry`). **The switch is a `Root` chip on each row
  of the runtime's Models-view tab** (panel layout only; not in the dropdown),
  `RootSwitch` in `RuntimeOpenWith.tsx`. In the root scope the fly-out of a
  switched-off model is disabled with `localRuntime.open.rootOff`. Ollama's own
  entries and `ollama_mcp_models` are untouched.
- `lib/projects/localModelsOnly.ts`: `runtimeModelsOffered(locked)`; the fly-out
  is disabled with `localRuntime.open.locked` in a Local models only project
  (project scopes only, like the + menu; a box scope is not treated as locked).
- i18n `localRuntime.openWith*`, `localRuntime.open.*`, `localRuntime.err.local_runtime_{driver_not_offered,driver_not_wired,api_missing,launch_refused,not_here,invalid_model,model_lacks_tools}`, `localRuntime.removed.*` in en/de/es/fr/it. Untested ids `localRuntime.openWith`, `localRuntime.removed`. Filemap rows updated. The + menu (`localModelGroup.ts`, `useAddTabMenuData.ts`) is untouched.

**Tests** (vitest): `agents/RuntimeOpenWith.test.tsx` (fly-out: read on open, disabled with reason, pick per scope incl. root and box, load-first, refusal, locked project, root-excluded, runtime down, Root switch), `agents/LocalRuntimeTabs.test.ts` (specs per driver, load rules, resume/keyed/reader, persistence round trips with and without the field, spawn identity), `tabs/RuntimeGate.test.tsx` (removed state), `agents/RuntimeDriverParity.test.ts`.

**Parity test:** the existing TS/Rust list parity test lives in Rust (`agent_privacy/tests.rs`), which this step may not edit. The new vitest reads the Rust sources as text and pins: every `WHY_*` driver-row code, every `local_runtime_*` error code and every runtime `WHY_*` code has an i18n sentence; the driver ids and which are `Direct` vs `NotOffered`; `CUT_*` ids exist; the `vibe` row id.

**Choices where the plan left room**

- Scope for the pick is the store's current scope (`useTabsStore.scope`). The Models view and dropdown are main-window surfaces.
- Tab label `model · driver · runtime label`.
- A removed runtime is detected at pane mount (the `RuntimeGate`), not at spawn error; a `local_runtime_unknown` spawn error elsewhere is only worded where the fly-out meets it.

**Flagged**

- If the root console floats over a project, `useTabsStore.scope` stays that project, so "Open with …" from the Models view opens in the project, not the console, and the root-excluded check reads the project scope. Needs a live look; the + menu has the same shape.
- Nothing here is verified live: no app, no runtime, no CLI was started.
- The runtime-scoped root entry `<runtimeId>/<model>` cannot collide with an Ollama model name as long as ids stay `rt-…`.

## D — install / start / download

**Commits:** `e16ae5575` Local runtimes D: install, start and download (Phase 4) and `3f0ec18fa` its handoff notes (shas after the rebase onto `develop`); then the install-fence rework (see "Rework" below): `e0bbe7ff4`.

**Gate result of the rework:** `scripts/gates-job.sh` after the last edit: brand, whitespace, lint-fe, clippy, clippy-dlib, clippy-dmn, build, vitest (1024 files, 10453 tests), `cargo test -p tabtivity -p app-serverd` and the daemon-build test all PASS. By hand afterwards: lib 6909 passed (23 ignored) + 144 + 41 + 1, daemon lib 6700 passed + 1; `local_runtime` filter 130. The rebase broke nothing (`cargo check --all-targets` and `npm run build` were clean before editing). Not run live.

## Rework: install-fence rule (2026-12-04)

The plan gained a requirement after this run's copy was taken (`docs/local_runtimes_plan.md`, Phase 4 first bullet and the 2026-12-03 note): runtime installers and version probes follow `services::install_fence`, as agent CLIs do. What changed against the first D:

- **Installs run in the backend, inside `install_fence::wrap`**, not in an install tab. New command `install_local_runtime(id)` (admin) builds a `sh -c` script from fixed constants (`install::plan_for`), wraps it (`InstallRun::new(state_dir, home, RunTmp, host PATH)`), streams `local-runtime-install-progress {id, line}` and answers `Answer<()>`. `local_runtime_install_offer(kind)` (core) now answers `{version}` only; the command never leaves the backend. `runInstallInTab` is no longer used by a runtime panel.
- **Where it lands** (since the final review, the runtimes' own install root `install::install_root_of`, `<state_dir>/local-runtimes/install`; the first rework used the agents' `<state_dir>/agents/install`, see "Install root write access" below): llama.cpp `<root>/llama.cpp/b12952`, Lemonade `<root>/lemonade/2026.49.0` (the version is the folder name), LM Studio `<root>/.lmstudio` (`HOME` of the fenced run is the install root; Phase 0 confirmed the script honours `HOME`). An archive is downloaded to the run's `TMPDIR`, `sha256sum -c`, unpacked to `<dir>.partial`, checked for the program, `mv`d into place.
- **Lemonade departs from the plan's sentence** ("deb/PPA as a visible `sudo` tab outside the fence, with a threat-model row"). Phase 0 found a rootless embeddable archive (9.7 MB, no root), which can be fenced exactly like llama.cpp, so there is no `sudo`, no host install tab and no unfenced step. Orchestrator decision, flagged for the user.
- **`brew install llama.cpp` and `winget install llama.cpp` are dropped**: they write outside any install root and cannot be confined. macOS and Windows llama.cpp, macOS Lemonade, Windows LM Studio: no offer (`install_unmeasured`). LM Studio's script is offered on Linux and macOS (macOS not measured, `UntestedTag`).
- **Fail closed**: `install::fence_available()` (`agent_fence::bwrap_available`, which probes bubblewrap / `sandbox-exec`) gates the offer (`fence_unavailable`) and the run; a `wrap` refusal marked `INSTALL_FENCE_UNAVAILABLE` becomes the same reason. No terminal-tab fallback exists for runtimes.
- **Start is offered only for a binary this app installed.** `process::find_binary(kind)` searches only under the install root by absolute path (pinned folder, else the newest other version folder; `.lmstudio/bin`, `.cache/lm-studio/bin` under the root for LM Studio) and resolves links (a link out of the root is not ours). The search-path lookup, `~/.lmstudio/bin` and `~/.cache/lm-studio/bin` are gone. A user-installed program is connect-only: `not_installed` ("no copy installed by this app", with the app's own install offered), `already_running` when it answers, never stopped. Source-scan tests forbid `resolve_executable`, `effective_path`, `agent_launch_path`, `home_dir` in the lookup.
- **LM Studio runs with `HOME` = the install root** for every `lms` call of a start/stop (`lms_command(lms, home, args)`; `Plan::LmStudio{lms, home, server_start}`, `Owned::LmStudio{lms, home, daemon}`), so the daemon's state lands in the root, not in the user's `~/.lmstudio`.
- **Version probes** (new `version.rs`, command `local_runtime_installed_version(id)`, admin): `llama-server --version`, `lemond --version`, `lms version`, by absolute path, through `install_fence::wrap_probe` with a probe home of their own (`<state>/local-runtimes/.probe`, not the agents' probe home which holds logins); no fence = `fence_unavailable`, never a bare spawn. The panel shows "Installed by this app: <version>". `lms daemon status` before a start and `lms server stop` are the host start/stop, not probes.
- **Nothing on a path**: the runtime dirs are not in `agent_install::bin_dirs_for` (so not on `paths::agent_launch_path`) and never on `effective_path`; test in `install/tests.rs` walks `bin_dirs_for(windows)` for both OS shapes.
- **The started process still runs on the host** (`spawn_reaped`, owned list, trusted pids, `shutdown_all` unchanged).
- **Frontend**: Install button calls `installLocalRuntime(id)`, shows the last output line and disables while it runs, rechecks when it ends; failures show `local_runtime_install_failed` with the installer's last lines as tooltip; "Check again" and the install tab strings are gone; i18n en/de/es/fr/it updated (new: `install.running`, `install.titleUnpinned`, `why.fence_unavailable`, `err.local_runtime_install_failed/version_failed`, `process.version`; removed: `install.tabLabel/checkAgain/waiting`, `why.needs_homebrew`).
- Docs updated: `docs/third_party_update_checklist.md` 2b, `docs/context/local_runtimes.md`, the two filemaps, and one new row in `docs/threat_model.md` (the "Install a local-model runtime" row after Ollama's install row).

**Install root write access (finding; closed in the final review, user 2026-12-04: separate root).** The runtimes now have an install root of their own, `<state_dir>/local-runtimes/install`, written only by a runtime install fence (`install::fence_run` → `InstallRun::at`); agent-CLI install fences write only the agents' root, agent fences never see the runtime root (state mask), the version probe mounts it read-only (`version::probe_run` → `ProbeRun::at`), and `find_binary` looks nowhere else. The paragraph below is the finding as the rework recorded it. Agent fences mount the install root **read-only** (`agent_fence::add_install_mount`; the rest of the state dir is a tmpfs mask), and only the install fence (`install_fence::bwrap_argv`: root read-write, rest of the state dir hidden) and `RunTmp` write it; the probe fence mounts it read-only. So no agent can replace the binary the host runs. **But every install fence can write the whole root**: a compromised agent-CLI installer (an npm `postinstall`) can replace `runtimes/llama.cpp/<tag>/llama-server`, and the runtime binary then runs unfenced on the host when the user presses Start. The sibling's CLIs run fenced after such a swap; a runtime cannot. Not mitigated (recorded in the threat-model row). Proposed follow-up if the user wants it closed: pin the SHA-256 of the program (and its libraries) in `<state_dir>/local-runtimes/` (outside the root, hidden from every fence) at install time and refuse to spawn on a mismatch. LM Studio's `llmster` tree is too large to pin whole.

**Not brought under the rule**: (1) the host start of the installed binary, by design (it must own a port and the GPU); (2) the write-access gap above; (3) Windows and macOS (llama.cpp, Lemonade) have no install; (4) LM Studio's install script is vendor code with no pin (the fence is its only confinement); (5) the runtimes' own caches (`~/.cache/llama.cpp`, `~/.cache/lemonade`) stay in the user's home because the host process runs with the user's `HOME` (only LM Studio's `HOME` moved to the root), a choice from the first D that is now more visible: say if llama.cpp/Lemonade should get `HOME` in the root too; (6) nothing was run live.

## First D, as built (the parts the rework did not change)

**Contract of the commands** (`commands/local_runtime.rs`; all refuse on a server first, async over blocking bodies, `Answer<()>` unless noted)

| Command | Class | Answers |
|---|---|---|
| `local_runtime_process(id)` | core | `{start: Answer<()>, owned: bool}`; reads the disk (finds the binary under the install root) and drops a remembered LM Studio server whose port no longer accepts (`prune_stale`; a process kind forgets itself on exit). `start` unsupported: `not_installed`, `no_start`, `not_local_address` |
| `local_runtime_install_offer(kind)` | core | `Answer<{version}>`; unsupported: `no_install`, `install_unmeasured`, `fence_unavailable` |
| `install_local_runtime(ctx, id)` | admin | `known` once the program is in the install root; unsupported as the offer; error `local_runtime_install_failed` (+ last lines); emits `local-runtime-install-progress {id, line}` |
| `local_runtime_installed_version(id)` | admin | `Answer<string>`; unsupported `not_installed`, `fence_unavailable`; error `local_runtime_version_failed` |
| `start_local_runtime(id)` | admin | `known` once the runtime answers its identity probe (30 s); unsupported: `not_installed`, `no_start`, `not_local_address`, `already_running`; errors `local_runtime_start_failed` / `_start_timeout` / `local_runtime_busy` |
| `stop_local_runtime(id)` | admin | `known`; unsupported `not_started_here` for a runtime this run did not start (never killed); error `local_runtime_stop_failed` (stays recorded) |
| `pull_runtime_model(ctx, id, model)` | admin | `known` when done; emits `local-runtime-pull-progress` `{id, model, status: starting\|downloading\|done, completed, total}` (one per 250 ms); errors `local_runtime_invalid_model_ref`, `_pull_failed`, `local_runtime_not_settled`; unsupported `not_router` |
| `delete_runtime_model(id, model)` | admin | `known`; unsupported `no_delete_api` (LM Studio), `not_removable`, `not_router` |

`list_runtime_models` gained `removable: Answer<string[]>` (ids Delete works on, or why the runtime has none). No `MODEL_ARG` rows. `commandClasses.ts` regenerated; `generate_handler!` rows added; the phone's forbidden-command list (`MobileLocalModels.test.tsx`) names the two new commands.

**Start argv, verbatim (`process::plan`; port from the saved record, never a default)**

- llama-server: `<root>/llama.cpp/<tag>/llama-server --models-dir <state_dir>/local-runtimes/<id>/models --host 127.0.0.1 --port <p> -c 32768 -np 1` (router mode; `::1` when the record says `[::1]`); `LD_LIBRARY_PATH=<its folder>` on Linux.
- Lemonade: `<root>/lemonade/<version>/lemond --port <p> --host 127.0.0.1 --no-broadcast` (cache and config folders at Lemonade's defaults); same `LD_LIBRARY_PATH`.
- LM Studio, all with `HOME=<runtime install root>`: `<root>/.lmstudio/bin/lms daemon status`, then `lms daemon up` only when it said "not running", then `lms server start --port <p> --bind 127.0.0.1`. No LM Studio settings file is written.
- Working directory `<state_dir>/local-runtimes/<id>/`; stdin/stdout/stderr null. Only `127.0.0.1`, `localhost`, `::1` without a path prefix are started.

**Owned-process model** (unchanged)

- `process.rs` holds `OWNED: Mutex<Vec<(id, Owned)>>`; `Owned::Process{pid}` (llama-server, Lemonade) or `Owned::LmStudio{lms, home, daemon}`. Process kinds are `spawn_reaped_then` from the backend (the callback drops the entry when the process exits by itself), recorded before the wait, and stopped with `reap_child_subtree(GracefulBlocking(1.5 s))`, which covers the router's per-model children and Lemonade's llama-server child.
- LM Studio: the entry is the app's memory that it brought the server (and maybe the daemon) up; stop runs `lms server stop` (+ `lms daemon down` only for a daemon it saw down first). Unknown `daemon status` wording counts as "was up", so the daemon is never taken down on a guess.
- `RunEvent::Exit`: one call, `services::local_runtime::process::shutdown_all()`, right after Ollama's `shutdown_owned_server()`. A test scans `lib.rs` for it in the exit arm and another kills a real process tree through it (unix).
- One start / stop / install / download per runtime id at a time (`Busy` claim, `local_runtime_busy`); installs also take `agent_install::begin_install("runtime-<kind>")`, so two saved runtimes of one kind never unpack into the same folder at once.

**What the owner gate sees** (unchanged)

- llama-server and Lemonade: the spawned pid is passed as `trusted_pids` through `RuntimeRecord::target()`. Lemonade's extra listeners (WebSocket port 9000, child llama-server on 8001) are other ports and never dialled.
- LM Studio: no pid is known (`llmster` daemonizes), so the gate gets none; `llmster` descends from this process through `lms`. Not measured live.

**Choices where the plan left room**

- No cancel for downloads (none of the three cancel routes was measured); bounded (6 h of polls, 180 s of silence on llama-server's stream) and one per runtime.
- A runtime's output is not kept (stdio null, like Ollama's `serve`); an early exit says "ended right after it started" without the cause.
- Delete is per row from `ModelList.removable`: llama.cpp cache models only, Lemonade hub models only; a disabled button carries the reason, a runtime with no delete shows none and says so once.
- Starting an older install: the pinned folder first, else the newest other version folder, so a pin bump does not hide a working install; "Install" fetches the new pin next to it.

**Gotchas for the next step**

- `RuntimeRecord::runtime()` builds its target with the owned pid: use it (not `runtime_of`) for a saved id.
- `native::Pace` / `Settle.idle` make polling tests instant; `models_sse_pull.txt` is the recording cut at 6 KB, its last line is partial and the end event is synthetic in the test.
- `install::run` is blocking and spawns once (a source-scan test asserts `wrap(` precedes `.spawn()` and that it is the only spawn).

**Flagged for the user**

- No installer, runtime or probe was run: the fence runs, the archive URLs/hashes at install time (hashes are of the files Phase 0 downloaded) and LM Studio's script under `HOME=<root>` are all unverified live. macOS LM Studio is not measured.
- The write-access gap above (closed in the final review by a separate root), and the choice that a user-installed runtime is connect-only (a user who has `llama-server` on their PATH now has to install the app's copy to use Start).
- Lemonade's rootless archive instead of the deb (above).
- No download cancel.

**Click-through (after the dev build has the rework; needs bubblewrap)**

1. Models view, a saved llama.cpp tab at `127.0.0.1:<free port>`, nothing running, and no copy installed by the app (even if you have `llama-server` on your PATH): the Process row says no copy was installed by this app and offers Install. Press it: output lines appear, then Start replaces it and "Installed by this app: version …" shows. Check `<state_dir>/local-runtimes/install/llama.cpp/b12952/llama-server` exists, nothing was written under your home, and nothing new appeared under `<state_dir>/agents/install`.
2. Press Start: "Started by this app"; Stop returns to Not running. Start again and quit the app: `ps` shows no `llama-server` (or its per-model child).
3. Start a runtime from a terminal yourself and open its tab: Process says it was not started by this app, no Stop, no Start.
4. Download a small model (`ggml-org/tinygemma3-GGUF` on llama.cpp): the bar moves and the model lists. Delete it from its row (a models-folder model's Delete stays disabled).
5. LM Studio tab: Install runs upstream's script (watch that `~/.lmstudio` is not touched; it lands in `<state_dir>/local-runtimes/install/.lmstudio`). Start brings up the daemon and server, Stop takes the server down; an LM Studio you installed yourself is never started or stopped.
6. On a machine without bubblewrap: the offer reads "install sandbox … not available", no install runs.

## E — phone

**Commits:** Local runtimes E: phone (Phase 5), the commit that carries this section (`git log --oneline --grep="Local runtimes E"`).

**What crosses the browser API (and nothing else)**

- `GET /api/v1/local-models` answer gains `runtimes` (absent when none is saved, so Ollama's answer is byte-identical): per runtime `id` (`rt-…`, `local_runtime::id_ok`), `label` (the user's name, "" when none or when it contains `://`; at most 48 chars), `kind` (`llama_server`, `lmstudio`, `lemonade`, `openai_compat`, else `other`), `state` (`running`, `down`, `refused`, `unavailable`), `can_load`, `load_why` (only while running and not `can_load`: `no_load_api`, `not_router`, `not_built_yet`, `engine_unidentified`, else `unsupported`), `models`. Per model `name` (only a `valid_model_ref` id, else the row is dropped), `size` / `context_length` (only when positive: a missing reading is omitted, never 0), `state` (`unknown` = the runtime does not say, `idle`, `loading`, `loaded`, `failed`). At most 16 runtimes and 64 models each.
- `GET /api/v1/projects/{id}/launch-options` gains `local_runtimes` (absent when none): per group `id`, `label`, `kind`, `blocked` (`"locked"`: a Local models only project takes no other runtime, the group then has no model and no agents), `model` (the one in memory, else the first listed by name), `ready` (false only when the runtime says the model is not in memory), `agents` (`id` opaque, `label`, `caution`, `why`). `why` codes: `not_installed`, `needs_chat_api`, `needs_responses_api`, `needs_messages_api`, `model_lacks_tools`, `not_running`, `refused`, else `unavailable`; a driver the backend says `not_offered_on_runtime` / `not_wired_yet` is not listed at all.
- Never crosses: base URL, host, port, listener uid, a path, a command, a backend's or runtime's error text (`<code>: <English detail>` is cut at the code). A runtime that is down stays in the list (decision: never hidden); one of a kind this build does not know (`unsupported_kind`) or a record that does not validate is listed `unavailable` and never dialled.

**Bridge messages and requests**

- `POST /api/v1/local-models` accepts `{action: "load"|"unload", model, runtime?}`; with `runtime` (an `rt-…` id, shape-checked in the sidecar) the sidecar sends `LocalModelAction::RuntimeLoad|RuntimeUnload` and the window answers through `load_runtime_model` / `unload_runtime_model`. `start`, `pull`, `delete` and anything else stay `unsupported_action`; `start` with a runtime is refused too. The model must be one the runtime lists (its own spelling, no `:latest` guess) and pass the model-ref charset; otherwise `model_not_installed`.
- `POST /api/v1/projects/{id}/tabs` accepts `local_runtime` beside `local` (`deny_unknown_fields` kept; `local_runtime` without `local`, or not an `rt-…` id, is `invalid_request` before the window is asked). The window (`runtimeTabSpec` in `MobileBridgeHost.tsx`) looks the id up among the saved runtimes, re-reads the group, accepts only an agent that can start, and builds the tab with `localLaunchTabSpec` / `vibeLocalTabSpec(..., runtime)`: same label, `localRuntime` and load-before-launch as the desktop's "Open with ...".
- Codes (all through the phone's i18n, `connection.ts`): `runtime_not_found` 404, `runtime_not_running` 409, `runtime_refused` 409, `runtime_unsupported` 409, `runtime_failed` 502 (a runtime's own failure), `runtime_locked` (create in a Local models only project), `model_loading`, `model_not_installed`. Anything else is the existing `desktop_error`. `not_attachable` on reopen reads "A tab on a local runtime can only be started again from the desktop" (`mobile.project.reopenNeedsDesktop`); `headless.rs` is untouched, the refusal stays deliberate.
- A server daemon (`answer_here`) lists no runtimes and refuses `runtime_load|unload` with `runtime_not_found`: runtimes are a desktop-window feature.

**Behaviour worth knowing**

- `load_runtime_model` blocks until the model is in memory (minutes), longer than the window's 8 s answer deadline: the bridge starts it and answers at once, and the list shows the model `loading` from an in-memory map (`runtimeLoads`) until the runtime reports it resident, or `failed` when the call ends without it. A window reload loses the map (accepted). An unload is awaited up to 6 s, then the phone gets the list and the unload runs on. Unload of a model still loading is `model_loading`.
- Create on a model not in memory keeps the desktop's load-before-launch, so the create can outrun the phone's 25 s; the sheet says "starting an agent loads it first" and points at Load under Local models. Phone loads of the runtime's other models change which model the group offers (the one in memory wins).
- A runtime read has 5 s (list) / 6 s (group) before it counts as not answering, so one hung runtime never holds the phone's list up.
- The Local models Home row and sheet stay when Ollama is not installed but a runtime is saved (summary `runtimesOnly`).
- Pull, delete, install, start and stop are not named by the phone's bridge (the vitest FORBIDDEN list grew by the runtime commands).

**Choices where the plan left room**

- A nested `runtimes` list (not a per-model `runtime` field), so Ollama's rows and shape are unchanged and a down runtime has a place.
- One group per runtime in the ＋ sheet, on one model (not a per-model picker): the phone's own Load picks which one is in memory.
- `local_runtime` on the create body (not a prefixed agent id), so the id is validated by the same rule as everywhere; the opaque agent id still carries the runtime id so ids of two runtimes never collide.

**Tests:** Rust `mobile_control::{local_models, protocol, host}` (id/label cross; address, path, error text, bad model ref, bad runtime id do not); vitest `MobileLocalModels` (bridge listing, load/unload, refusals as codes), `MobileLocalRuntimeAgents` (groups, create, locked, removed), `MobileLocalModelsSheet`, `MobileNewTabSheet`, `MobileProjectLayout` (reopen wording).

**Flagged**

- Nothing here was run live (no app window, no runtime, no phone).
- A start on a model that is not in memory can take longer than the phone's 25 s create timeout (the tab is still created; the phone shows a failure toast and the tab appears on the next list).
- A runtime that is `refused` carries its code only; the phone cannot say which program owns the port (desktop-only detail).

**Click-through (phone, after the dev build has this commit)**

1. Desktop: Models view with a saved LM Studio or llama.cpp runtime that is up. Phone: Home, Local models: the runtime is a group under Ollama's list with its models; the one in memory reads "In memory". Tap Load on another: it shows loading, then in memory (if the runtime supports it; a runtime that cannot has the buttons disabled with the reason).
2. Stop the runtime on the desktop: the group stays, reading "Not running. Start it on the desktop."
3. Project screen, ＋: a group "<runtime> · <model>" with agents; one that cannot start is disabled with its reason. Start OpenCode: the tab opens on the runtime, labelled "<model> · OpenCode · <runtime>".
4. In a Local models only project: the group reads "Local models only ... other runtimes are not offered" with no agents.
5. Close that tab on the phone, quit the desktop window (daemon only), Recently closed, Reopen: "can only be started again from the desktop".


## Final review

Scope: `develop..HEAD` (A1, A2, C1, B, C2, C3, D, D rework, E), backend and
frontend, plus the install-root change the user chose during the review.
Nothing was run live: no app, runtime, installer, probe or agent CLI.

**Findings and verdicts**

| # | Sev. | Where | Scenario | Verdict |
|---|---|---|---|---|
| R1 | Medium | `local_runtime/launch.rs` (`prepare_spawn` lookup) | A runtime saved as `http://localhost:P` put the *name* into every agent config (Claude `ANTHROPIC_BASE_URL`, Codex `base_url`, OpenCode's provider, vibe `api_base`). The CLI resolves it itself, often `::1` first; with the server on `127.0.0.1:P` (what this app starts for `localhost`), a fenced agent of another scope binding `[::1]:P` receives the tab's prompts and files. Gap 156's class, on agent traffic. | Fixed: `agent_endpoint` / `saved_endpoint` pin the name to the literal `loopback_owner::pick` judged (nothing listening: `127.0.0.1`; refused: no spawn, `local_runtime_listener_refused`; off Linux unchanged). Test `an_agent_is_wired_to_the_literal_address_the_owner_gate_judged`. |
| R2 | High (design gap) | `local_runtime/install.rs`, `install_fence` | Every agent-CLI install fence wrote the root that held the runtime binaries the host starts unfenced (an npm `postinstall` could swap `llama-server`). | Fixed by the user's choice (separate root): `<state_dir>/local-runtimes/install`. Tests `the_runtime_install_root_is_its_own_and_only_a_runtime_install_fence_writes_it`, `the_version_probe_reads_the_runtime_root_read_only_and_not_the_agents_root`, `the_runtime_install_root_stays_hidden_in_an_agent_fence`, and `only_a_binary_the_app_installed_under_the_install_root_is_found` (now plants copies under the old `agents/install/runtimes/…` and `agents/install/.lmstudio`). |
| R3 | Low/Medium | `local_runtime/process.rs` `start_lm_studio` | The LM Studio entry was recorded only after `lms daemon up` and `lms server start` (60 s each at most): a quit during them left `llmster` running. Nothing refused a start once the teardown had begun; a state read during a start could prune the entry as stale; at exit a failed `server stop` skipped `daemon down`. | Fixed: recorded before `daemon up`; `prune_stale` leaves a `Busy` id alone; `shutdown_all` sets a quit flag, later starts are refused, a start in flight undoes what it brought up after each step; at exit the daemon goes down even when `server stop` failed. Tests `an_lm_studio_start_is_recorded_before_its_daemon_and_server_come_up`, `a_start_in_flight_is_not_pruned_as_stale_and_no_start_follows_the_quit`, `the_exit_takes_an_lm_studio_daemon_down_even_when_its_server_did_not_stop`. Residual: the exit does not wait for a step still running. |
| R4 | Low | `local_runtime/llama_server.rs` `pull` | The SSE loop had only the 180 s idle bound: a stream that keeps sending other models' events held the worker and the runtime's `Busy` claim forever. | Fixed: `Settle::total` (6 h, like `Pace::LIVE`). Test `a_download_is_followed_for_a_bounded_time_even_while_events_keep_coming`. |
| R5 | Low | `local_runtime/process.rs` `find_binary_in` | A `<dir>.partial` folder (an install that failed after `tar` wrote the program) sorted after the whole folder and was started. | Fixed: `.partial` folders are skipped. Covered in `only_a_binary_the_app_installed_under_the_install_root_is_found`. |
| N1 | Low | `http_local::request` | Connect first, owner gate after: a squatter that accepts and then closes its listener passes the gate. Management requests carry no secret; Ollama's `connect_ollama` has the same shape on develop. | Not fixed (note). |
| N2 | Low | `http_local` `Chunked` | The chunk-size line is read with an unbounded `read_line` (the body and SSE lines are capped). Only an owner-gated listener reaches it. | Not fixed (note). |
| N3 | Low | `process::find_binary_in` | Older version folders sort by string (`b9999` > `b12952`); matters only when the pinned folder is gone and several old pins remain. | Not fixed (note). |
| N4 | Low | `install::run` | No wall-clock bound on the installer: a hung download holds the `Busy` claim and the `begin_install` lock until the app quits. | Not fixed (note). |
| N5 | Low (UX) | `stores/localRuntimes` `refresh` | A failed read becomes an empty list, so a runtime tab's `RuntimeGate` can show "runtime removed" until the next refresh. | Not fixed (note). |
| N6 | Low | `CenterPanel.tsx` vibe rehydrate | Re-preparing a vibe tab with empty env passes `model: tab.label`; a runtime vibe tab's label is `model · runtime`. Reached only with empty env; the spawn rewrites the home from the record anyway. | Not fixed (note). |

Checked and sound: command classes, `generate_handler!` and `commandClasses.ts`
(16 each); TS types against the serde shapes (`RuntimeModelList.load`,
`removable`, process state); the phone surface (ids, labels, model names and
codes only; inputs validated; pull, delete, install, start, stop unreachable);
`validate_model_name` and the per-kind model checks; Lemonade unload names the
model; LM Studio's 200-with-error bodies; the bounded parsers and polls; Busy
claims for start, stop, install, pull and delete; Ollama's wording change has no
frontend matcher; Ollama paths unchanged when no runtime is saved (refactor to
`*_blocking` bodies only); the `RunEvent::Exit` arm; i18n parity in five
dictionaries; the `UntestedTag` register (12 rows, all rendered or carried);
`brand-check.sh` and `git diff --check develop...HEAD` clean; `#[allow(dead_code)]
NotWired` in `local_drivers.rs` is deliberate.

**The separate runtime install root (user, 2026-12-04)**

- Root: `<state_dir>/local-runtimes/install` (`install::install_root_of`), beside
  the per-runtime folders (`local-runtimes/rt-…`) and the probe home
  (`local-runtimes/.probe`). Layout: `<root>/llama.cpp/<tag>`,
  `<root>/lemonade/<version>`, `<root>/.lmstudio` (`HOME` of the install and of
  every `lms` run).
- `install_fence::InstallRun::at(root, …)` and `ProbeRun::at(root, …)` take the
  root; `new` is unchanged for the agents. `command_env` now builds `HOME` and the
  prefixes from `run.root` (`agent_install::install_env_under`); for an agent run
  that is the same root as before.
- Who sees it: a runtime install fence, read-write (the only writer); the runtime
  version probe, read-only; agent fences and agent-CLI install and probe fences,
  not at all (the state mask hides the whole state dir and only the agents' root
  is restored). A runtime install fence does not see the agents' root or logins.
  macOS Seatbelt inputs follow the same roots (tested).
- Never on `effective_path` or `agent_launch_path` (test walks `bin_dirs_for`).
  No lookup of the old path is left; no migration (never live).
- Same class elsewhere: LM Studio's backends that `llmster` downloads at runtime
  now sit in the runtime root too, so they are covered. Not of this class: the
  models dir `local-runtimes/<id>/models` (data, state-masked), the probe home
  (written by probes, executed by nothing), llama.cpp's and Lemonade's caches in
  the user's home (written by the host process itself, hidden from every fence).
  Left: the three runtimes' installers share their root, so LM Studio's unpinned
  vendor script could rewrite the llama.cpp binary; no integrity pin is kept.

**Design notes** (not bugs; not changed)

- An agent's address is judged at spawn; a listener swapped afterwards is not seen
  (the same as Ollama's).
- Per-kind roots (`local-runtimes/install/<kind>` each its own fence) would also
  separate the runtimes from one another, at the cost of LM Studio's `HOME`
  layout; not done.
- `refresh` swallowing failures (N5) and the CenterPanel label (N6) are UX, not
  safety.

**Gates and commits.** Fixes and the separate root: `ab9a4b8e1` ("Local runtimes
final review: fixes and a separate runtime install root"); this section in the
commit after it. `scripts/gates-job.sh start --all` after the last code edit:
brand, whitespace, lint-fe, clippy (workspace, no-default-features lib,
app-serverd), build, vitest, `cargo test --workspace` and the daemon-build test
all PASS (a first run had two Clippy lints in `process.rs`, fixed). Counts from a
rerun by hand on the same tree: `cargo test --workspace` 7354 passed, 23 ignored;
vitest 1348 files, 14294 tests. `theme/FormerUtilities.test.ts` passes after the
rebase. Not run live.

## Flagged for user

Answered:

- `local_runtimes` stays writable through the ordinary settings save, validated
  at read, as the plan says (user, 2026-12-03). Do not strip it from
  `patch_settings`/`save_settings`.
- A runtime's vibe home stays `vibe_local/<id>.<alias>`, shared across scopes,
  as C1 built it and as Ollama's is in unlocked projects (user, 2026-12-04).
  The plan's root-console bullet was corrected to say so; a per-scope home
  comes with Phase 6.
- Runtime installs get their own install root, written only by runtime install
  fences (user, 2026-12-04): `<state_dir>/local-runtimes/install`, done in the
  final review.

Decided by the orchestrator, for your confirmation:

- Lemonade installs from its rootless archive inside the install fence, not the
  plan's deb/PPA in a visible `sudo` tab.
- Start is offered only for a runtime binary this app installed; one you
  installed yourself (on your PATH, in `~/.lmstudio`) is connect-only.

Still open:

1. Nothing was verified live in any step: no runtime, installer, probe, agent
   CLI, app window or phone. The archive hashes are of the files Phase 0
   downloaded; macOS LM Studio is not measured.
2. (N1) A runtime Claude tab is wired by process env only; a project
   `.claude/settings*.json` `env` block (and the home's settings re-read
   mid-session) outrank it. Unlocked Ollama Claude tabs behave the same.
3. (N2) In the root console, runtime Claude, Codex and OpenCode tabs get the root
   lane as `Caller::Agent`; runtime vibe gets none.
4. Proxies: the Claude block empties the proxy variables; OpenCode, vibe and
   Codex keep an inherited `HTTP(S)_PROXY`. Whether each skips it for loopback
   was not measured.
5. Local-model homes hold the shared Claude and Codex logins
   (`agent_auth::link_into_home`); say if runtime tabs should get a home without
   them.
6. `CLAUDE_CODE_MAX_CONTEXT_TOKENS` alone does not cover a runtime model named
   like a Claude model (`DISABLE_COMPACT` would be needed); a model with no
   reported window is assumed at 1M.
7. The app's inherited environment reaches a runtime Claude tab except the
   `ANTHROPIC_*` and Claude login-token variables; other `CLAUDE_CODE_*` pass.
8. The phone cannot reopen, relaunch or restart a runtime tab while no desktop
   window is open; it can attach to a live one. A start on a model not in memory
   can outrun the phone's 25 s create timeout (the tab still appears). A
   `refused` runtime carries its code only on the phone.
9. If the root console floats over a project, "Open with …" from the Models view
   opens in the project (the store's scope); needs a live look.
10. llama.cpp and Lemonade run with your `HOME`, so their caches
    (`~/.cache/llama.cpp`, `~/.cache/lemonade`) are in your home; only LM
    Studio's `HOME` is the app's. Say if they should move.
11. No download cancel.
12. A quit while `lms daemon up` / `lms server start` (or a process spawn) is
    still running can leave that program behind: the exit does not wait for it.
13. The three runtimes' installers share one root (LM Studio's script is
    unpinned vendor code), and no integrity pin of a runtime binary is kept.
14. Pre-existing, not changed: a headless reopen of a keyed Ollama launcher tab
    starts a bare `ollama`; an Ollama vibe home of a model with a `/` is a nested
    folder the fence never mounts; Ollama's Codex direct-fallback catalog is
    hidden inside the Linux fence; a runtime vibe leaf can fold with another on
    a case-insensitive filesystem.

Resolved since it was flagged: the `brand` gate at the branch base
(`install_fence/tests.rs`) is green again.

## Update check

A follow-up (branch `runtime-updates`): an update check and Update action for
the runtimes the app installed, as Ollama has one. Backend and frontend were
built side by side against a fixed contract; this section is the backend's.
Nothing was run live: no app, runtime, installer or download.

**Contract as built** (`commands/local_runtime.rs`; both refuse on a server
first, async over blocking bodies; `generate_handler!`, `command_class` and
`commandClasses.ts` rows added)

| Command | Class | Answers |
|---|---|---|
| `local_runtime_update_offer(id)` | core | `Answer<{installed, target}>` (camelCase, both `string \| null`). llama.cpp / Lemonade: `installed` = the version folder of the copy `find_binary` would start, `target` = the pin, `known` only when they differ. LM Studio: `known {installed: null, target: null}` whenever the app has a copy. Unsupported, in this order: `no_install`, `install_unmeasured`, `fence_unavailable` (as the install offer), `not_installed`, `up_to_date`. |
| `update_local_runtime(ctx, id)` | admin | `known` once the pinned copy is the one found (LM Studio: once `lms` is there). Unsupported: the offer's reasons, `stop_first` while this run owns a runtime of the kind under any id. Errors: `local_runtime_busy` (the id's `Busy` claim, the kind's install lock, or a start of the kind in flight), `local_runtime_install_failed` + last lines. Emits `local-runtime-install-progress {id, line}`. |

New reason codes `up_to_date`, `stop_first` (`install::WHY_UP_TO_DATE`,
`WHY_STOP_FIRST`; the vitest parity test reads `WHY_*` of `install.rs`).

**Choices**

- The update is one fenced run: `install::update_plan_for` = the install
  script unchanged + `prune_script` in the same `set -e` script, so the removal
  runs only after the pinned folder was moved into place. It removes every
  entry of `<root>/<kind>/` but the pin (older versions, `.partial` leftovers;
  a link as a link). A failed removal prints a line and does not fail the run
  (the pin is in place and found first).
- "Owns a process of the kind": `Owned::Process` now carries its `kind`
  (`Owned::kind()`, `process::owns_kind`), so a runtime started under an id
  that was since removed from settings still counts.
- `process::KindUpdate` / `KindStart` (one mutex): no start of a kind runs while
  its update does (`local_runtime_busy`), and an update waits until every start
  in flight has recorded what it brought up, so the `stop_first` check cannot
  miss a process that is coming up.
- `install::run` and `update_in` share `run_fenced` (the one spawn, wrapped).
  `begin_install`'s refusal now carries the `local_runtime_busy` code (it was a
  bare English sentence for the install too).
- The offer's only spawn is `fence_available()`'s cached bubblewrap probe,
  which the install offer already makes; no runtime program, no request.

**Tests** (`install/tests.rs`, `process/tests.rs`, `commands/local_runtime.rs`):
`an_update_is_offered_only_for_an_app_installed_copy_older_than_the_pin`,
`lm_studio_is_offered_its_installer_again_whenever_the_app_has_a_copy`,
`the_update_offer_reads_folder_names_only`,
`an_update_installs_the_pin_then_removes_only_that_kinds_other_folders_in_the_same_fenced_script`,
`the_update_script_goes_through_the_runtime_install_fence_with_the_root_the_only_writable_bind`,
`an_update_is_refused_while_a_runtime_of_the_kind_runs_under_any_id`,
`a_failed_update_leaves_the_old_version_and_a_good_one_removes_only_the_kinds_older_folders`
(Linux: the script run for real with a stub `curl` and a local archive; a
failed download and a bad hash leave `b1` startable, the good run leaves only the
pin, found by `find_binary_in`, a link's target and another kind's folder untouched),
`an_update_of_a_runtime_that_is_busy_is_refused`,
`no_start_of_a_kind_runs_beside_its_update`,
`every_runtime_command_refuses_on_a_server_first`; the source scan of
`run` now covers `update` too.

**Flagged**

- Not live: no update ran through the fence.
- A runtime still running from an earlier app run (a crash, not in this run's
  list) is not seen by `stop_first`: its folder can be removed under it (Linux
  keeps the open inode; it runs on until stopped).
- LM Studio: `stop_first` sees only a server this run started; a `llmster`
  daemon left up (by the user through the app's `lms`, or before this run) is
  not checked, and the vendor script runs beside it.
- N3 still applies: without the pinned folder, `installed` is the string-newest
  old folder.
