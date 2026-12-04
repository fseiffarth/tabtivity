# More local-model runtimes besides Ollama — Plan

> **Status: plan only (2026-12-03).** Nothing is built. Code facts come from a
> read-only survey of `develop` at 533b0d585. Runtime facts come from a web survey
> of primary docs on 2026-12-03. Items marked *unverified* there are claims that
> Phase 0 measures before any code depends on them. This plan supersedes backlog
> items #201b–d (`todo/group-s-agents.md`, `rg -n '^201\.'`). #201a stays done.

## Context

The user: *"it should offer more options what are the most used providers for
local models?"*

Today Ollama is the only local runtime, and it is wired in deeply:

- `commands/ollama.rs` has 5,025 lines and 42 commands.
- `services/ollama_client.rs`, `local_drivers.rs` and `ollama_local.rs` hold
  about 2,000 more.
- There are about 86 `invoke` sites in `src/`, and 12 persisted `ollama_*`
  settings keys.
- The security pieces assume Ollama's native API: the locality verdict
  `model_is_local_at`, the local-lane route table, the launch-line allowlist and
  the Claude managed-settings pin.

The OpenCode custom endpoint (`services/agent/agent_api_keys.rs`) already reaches
`http://127.0.0.1:<port>/v1`, but it is shaped for cloud APIs:

- It needs a key and a monthly token limit.
- It refuses unmetered streams and passes only `/chat/completions` and `/models`.
- It works for OpenCode only and is hidden in local-only projects.

So it is a stopgap, not a local runtime.

**Outcome:** in the Models view ("Add runtime…") the user can add llama.cpp, LM Studio,
Lemonade, or any OpenAI-compatible local server next to Ollama. Its models then
appear **next to Ollama**:
- in the header's local model menu (the Models button dropdown), each provider
  is a sibling block in the Local Models section;
- in the Models view, each provider is a tab beside the Ollama tab. Each model row has an "Open with …" fly-out that starts an agent CLI
on it in the current project, root console or box. The rows load and unload a
model where the runtime's API allows it. The + menu and Ollama keep every
behaviour they have today.

## Which runtimes, and why (web survey 2026-12-03)

| Runtime | Why it is in or out | What it serves for us |
|---|---|---|
| **Ollama** (189k ★, MIT) | Stays the default and is unchanged. | Everything, as today. |
| **llama.cpp `llama-server`**, router mode (137k ★, MIT) | The engine under most other runtimes. Vulkan treats the 890M iGPU as a first-class target, with no `OLLAMA_IGPU_ENABLE` drop-in. | OpenAI chat, `/v1/responses`, Anthropic `/v1/messages` (+ count_tokens), `/infill`, `timings`. Router: `GET/POST/DELETE /models`, `/models/load`, `/models/unload`, `/props`. The default port moved between versions, so it is never hardcoded. |
| **LM Studio / `llmster`** (closed app, `lms` MIT) | The largest GUI user base. A headless daemon exists. First-party docs for Claude Code and Codex. | `/api/v1/models` with tool-use, reasoning and max-context fields, load/unload/download, TTFT and tok/s stats. Anthropic `/v1/messages` since 0.4.1, OpenAI incl. responses. No delete endpoint found. |
| **Lemonade** (AMD, Apache-2.0) | Built for Ryzen AI APUs: Vulkan on gfx1150, plus an XDNA2 NPU path. It is the only other runtime with the full Ollama API. | Ollama `/api/*` (3 of 8 endpoints partial), OpenAI, Anthropic. Own `/v1/pull`, `/load`, `/unload`, `/delete`, `/health`. |
| **Generic OpenAI-compatible URL** | One row covers vLLM, SGLang, LocalAI, llama-swap, KoboldCpp, Jan, Docker Model Runner and mlx-lm. None needs native work to chat, and most have no load/pull API. | `/v1/models`, `/v1/chat/completions`, plus `/v1/responses` and `/v1/messages` when a probe finds them. Unmanaged: no load, pull or capabilities beyond the probe. |
| Out | GPT4All (stale since 2025-05), text-generation-webui (UI-first), Foundry Local (REST "may change without notice", no AMD path on Linux), Bionic (an LM Studio agent app, not a runtime). | — |

## Decisions (answered by the user, 2026-12-03)

- **U1 — runtimes in v1:** all four. llama-server, LM Studio (`llmster`) and
  Lemonade get native adapters, and there is a generic OpenAI-compatible URL
  row. Phase 0 measures each one, and a runtime whose agents fail there drops to
  the generic row.
- **U2 — local-models-only projects:** later, in Phase 6. v1 offers other
  runtimes in unlocked projects only, and locked projects keep Ollama
  (decision 6).
- **U3 — where the models show:** **not in the + menu.** They show in the local
  model menu (`components/layout/LocalModelMenu.tsx`) and the Models view.
  `localModelGroup.ts` and the + menu stay Ollama-only and unchanged.
- **U3b — next to Ollama** (user, 2026-12-03):
  - In the dropdown's Local Models section every provider is a sibling block of
    the same shape. Ollama is the first block.
  - In the Models view every added runtime is its own tab beside the Ollama tab.
    There is no single "Runtimes" tab.
- **U4 — starting a tab:** from the model's row. An "Open with …" fly-out lists
  the agent CLIs that work on that model (decision 7) and opens the tab in the
  current scope.
- **U5 — scopes:** everywhere from v1: projects, the root console and boxes.

## Fixed decisions (mine; change any before the build)

1. **Additive, Ollama untouched.**
   - Existing `ollama_*` code, commands, settings keys and UI stay as they are.
     There is one exception (U3b): Ollama's block in the dropdown gets a provider
     sub-label "Ollama" so its siblings read as peers. Its rows and doors are
     unchanged.
   - New code is runtime-neutral and lives in `services/local_runtime/`.
   - Ollama becomes one implementation of the seam by **delegating** to the
     existing functions, not by moving them.
   - No rename pass: 60 Rust and about 94 TS files name Ollama, and renaming them
     buys nothing.
2. **One new persisted key, `local_runtimes`** (`schema/settings.rs`). It is a
   list of `{id, kind, base_url, listener_uid?, label?}`, where `kind` is one of
   `llama_server | lmstudio | lemonade | openai_compat`.
   - Ollama is implicit and is not stored in that list.
   - An absent key means today's behaviour.
   - `id` is a fresh slug `rt-<random>`, checked with `storage::is_reserved_scope`.
     It is never the literal `ollama`: the id doubles as OpenCode's provider name
     (`--model <id>/<model>`), and `identify_local_launch` accepts `ollama/<m>` as
     the verified Ollama line.
   - It is a **typed field** of `Settings` (`schema/settings.rs`; the
     "named fields, not `extra` passengers" test) and of the TS `Settings`
     (`src/types/index.ts`, beside `agent_api_custom_endpoints`). A record whose
     `kind` this build does not know is kept on disk untouched, shown as
     "unsupported kind", and never dialled (persisted JSON round-trips).
   - The renderer can write `settings.json` (`patch_settings`, `save_settings`),
     so every field is **validated at read** (`runtime_for`), never only on
     `add_local_runtime`. Add and remove go through `storage::patch_json` with
     `rev += 1` (like `save_window_state`), so the whole-document save's
     compare-and-swap (`SETTINGS_STALE`) sees them.
3. **Endpoint rules follow 201a.**
   - Plain `http://` only.
   - Loopback only unless the existing opt-in `ollama_allow_remote_host` is on.
     It is reused for all runtimes and the UI calls it "allow a server on another
     computer".
   - `https://` is refused, as in `resolve_ollama_addr`.
   - Connects are bounded to 4 s.
   - Every request first passes `loopback_owner` through the owner gate, using
     the runtime's port and `listener_uid`. Today's gate is Ollama-only:
     `ollama_client::owner_gate` reads `named_listener_uid()` and the
     `OWNED_SERVER` pid, the refusal text names `ollama_listener_uid`, and the
     error prefix is `LISTENER_REFUSED`. Step A1 factors a neutral
     `owner_gate_for(addr, named_uid, trusted_pids)` (and a runtime-neutral
     `Refusal::describe` wording); `owner_gate` stays a thin Ollama wrapper.
   - **Linux only.** `loopback_owner::check` accepts everywhere else, so on
     Windows and macOS a runtime keeps address-only trust, the residual Ollama
     already has (`docs/context/server_mode.md`). The runtime tabs and blocks do
     not claim more.
   - A runtime the user started inside a fenced agent's shell is refused as
     `Fenced`, as Ollama is; that is the intended behaviour.
4. **The seam is a trait, `LocalRuntime`, with these questions:**
   - `probe` (engine identity and version)
   - `list_models`
   - `capabilities(model)` (tools, thinking, vision, context length)
   - `resident`
   - `load` / `unload`
   - `pull` / `delete`
   - `locality(model)`
   - `endpoints` (which of chat, responses, messages and infill exist)

   An answer a runtime cannot give is `Unsupported(reason)`, never a guess. The
   UI shows that reason, following the `LocalDriverInfo.available` pattern.
5. **The locality verdict fails closed per kind.** This is the seventh question,
   which #201b missed.
   - Ollama keeps `model_is_local_at`.
   - A native kind answers `Local` only when its probe identified that engine and
     its own model listing marks the model as local weights.
   - `openai_compat` never answers `Local`. It cannot be attested, because a
     proxy such as llama-swap or LiteLLM can hide a cloud upstream.
   - In v1 no non-Ollama runtime feeds the mail assistant, next-prompt or
     autocomplete. Those stay behind `ollama_local::preflight`, unchanged.
   - The Ollama gate is never asked about a runtime's address. Lemonade answers
     Ollama's `/api/tags`, so `model_is_local_at(<lemonade addr>, m)` could return
     `Ok` from the tags body alone, with none of decision 5's engine attestation.
     A runtime tab's `Identity::endpoint`/model (`root_mcp`, read by
     `root_mcp_mail` and `local_model_confirmed` through `tab_model_is_local_at`)
     is therefore never filled with a runtime address (see Step C1).
6. **Local-models-only projects and the network cut stay Ollama-only in v1.**
   - New runtimes are offered only in unlocked projects.
   - `driversForLockedProject` and `launch_prep` refuse them, naming the runtime.
   - Making them eligible (Phase 6) needs per-runtime lane routes, a JSON
     parser-differential review of each server, a locality attestation and a
     re-run of the per-driver cut verification. That is its own security round.
7. **Agent wiring without `ollama launch`.** Each driver is offered only where the
   runtime's `endpoints` probe found the API it needs:
   - **vibe:** `api_base = <url>/v1`, built like `vibe_local_config` but not
     byte-identical to it (see the vibe bullet below).
   - **OpenCode:** the inline `@ai-sdk/openai-compatible` provider that
     `opencode_ollama_config` already builds, generalized to name the runtime
     (provider id = the runtime id). It rides in `OPENCODE_CONFIG_CONTENT`, merged
     with the lanes' MCP config (`root_mcp::merge_opencode_mcp`). Today
     `launch_prep` injects `opencode_loaded_models_config` (Ollama's `/api/ps`)
     into **every** OpenCode spawn that `opencode_spawn_model` recognises; for a
     runtime tab it builds the runtime's provider instead, and the Ollama block is
     not asked for.
   - **Codex:** a provider block (`wire_api="responses"`, base URL) plus the model
     catalog from `capabilities`. Only where `/v1/responses` exists. The block is
     written into the scope's local-model home config by the backend at spawn, and
     the argv carries only the provider id (`-c model_provider="<id>"`), because
     decision 8 keeps every URL out of argv. `oss_provider="lmstudio"` (with
     `CODEX_OSS_BASE_URL`) is used only if Phase 0 shows it is equivalent.
     `local_catalog_path(model)` is keyed by model alone today: key it by runtime
     too (the context window differs per runtime).
   - **Claude Code:** there is **no direct form today**: `LOCAL_DRIVERS` has
     `fallback: None` for it, and `is_local_claude_line`, `local_claude_launch`
     (`agent_session.rs`), `localSessionTail`, `resumeArgsOf` and
     `localLaunchTabSpec` all key on `cmd == "ollama"`. The new form is
     `claude --model <m>`, with `ANTHROPIC_BASE_URL`, the model variables and the
     emptied proxy variables set by `launch_prep` at spawn (the env block of
     `claude_managed_settings`, not its `allowedProviders` pin: that file is for
     locked projects), the timeouts of `add_local_claude_timeouts`, and the
     session id as a plain `--session-id` (no `--` tail). It runs in the local-model
     home through `PtyOptions.local_model`, never the login home. Only where
     `/v1/messages` exists. The token string is a placeholder, never a key. Phase 0
     records what `ollama launch claude` sets (env, flags, settings) as the
     reference.
   - **vibe:** its per-model home is `vibe_local/<alias>`, shared by every scope
     and keyed by model name alone. A runtime's home is `vibe_local/<id>.<alias>`
     with a provider block named after the runtime, so two runtimes serving one
     model name never share a config, history or read-mail marker.
   - Pi, Cline, Droid and OpenClaw are **not offered** on non-Ollama runtimes in
     v1. Wiring them means writing each CLI's provider file into the agent home.
     The menu says why, as `needs_tools_unsupported` does.
8. **The launch-line allowlist stays an exact enumeration.**
   - `local_launch_line_ok` gets a runtime-aware variant that accepts the new
     direct forms, keyed by the tab's recorded runtime id.
   - **`identify_local_launch` stays Ollama-only.** It sees argv alone and cannot
     know a runtime id, and `agent_privacy::vet` refuses any line it cannot
     identify, which is exactly how every runtime line is refused in a locked
     project. A test pins that.
   - The runtime id travels in a new `PtyOptions.local_runtime` (`terminal/mod.rs`,
     `#[serde(default)]`, set by `TerminalView` like `local_model`), the TS
     `TabEntry.localRuntime` and the persisted `localLaunch.runtimeId`. Absent
     means Ollama. The backend turns the id into URL, env and config; a renderer
     that names an unknown id is refused at spawn.
   - The runtime's URL comes from `settings.json`, never from the argv or the
     renderer.
   - `terminal_service::local_launch_ok`, `keep_valid_local_launch` and the phone's
     discovery gate (`mobile_control/discovery.rs`, which runs in the sidecar and
     reads `settings.json` raw) take the runtime id and check it still exists.
     They are **not** unchanged.
9. **Tabtivity connects first, and manages only what it started.**
   - v1 connects to a runtime the user already runs.
   - Phase 4 adds one-click install and start through the existing install-tab
     flow (Install flows rule in AGENTS.md):
     - llama-server: a release binary or distro package, router mode,
       `--models-dir` under Tabtivity state.
     - LM Studio: `llmster` via its install script, then `lms server start`.
     - Lemonade: deb/PPA, then `lemond`.
   - A runtime Tabtivity started joins the `RunEvent::Exit` teardown, as
     `OwnedServer` does.
   - Tabtivity never edits another app's config: no LM Studio settings files,
     only arguments and its own state directory.
10. **Ports are never hardcoded.** A probe suggests the documented default (LM
    Studio 1234, Lemonade 13305, llama-server whatever its `--port` says) and the
    user's value wins.
11. **Desktop only in v1.**
    - The hosted daemon refuses non-Ollama kinds: `model_allowlist` assumes one
      shared Ollama. Every new command returns a refusal under
      `server::is_server()` (the class below is the second line), and `runtime_for`
      answers none there.
    - The phone shows other runtimes' models from Phase 5 on.
12. **Command classes.**
    - Listing the saved runtimes and their models, and probing a **saved** id:
      `core`.
    - Probing an unsaved URL (the Add dialog), add, remove, start, stop, load,
      unload, pull and delete: `admin`. A probe of a renderer-typed URL makes the
      daemon dial a renderer-chosen port; on the desktop that is the user's own
      machine, on a daemon it is not.
    - **No `MODEL_ARG` rows** for the new commands. That table is for `core`
      commands that forward a model to the shared Ollama (its test
      `every_listed_command_is_a_registered_core_command` pins that), and these
      commands refuse on a server anyway. `list_local_drivers`,
      `prepare_local_launch` and `prepare_local_agent` keep their rows; their new
      optional `runtimeId` argument is refused on a server.
    - Each new command is also registered in `lib.rs`'s `generate_handler!`, and
      `core_dispatch`'s `USER_CONFINED` table classifies any path-named argument.

## Design

### Backend (`src-tauri/src/services/local_runtime/`)

- `mod.rs`:
  - the `LocalRuntime` trait, `RuntimeKind`, `RuntimeRecord`
  - `runtime_for(id)`, which reads `settings.json` per call, like
    `resolve_ollama_addr`
  - `validate_base_url`, which reuses the 201a rules
- `ollama.rs`: delegates to `ollama_client` / `commands::ollama`. Behaviour must
  match today's command for command.
- `openai_compat.rs`:
  - `GET /v1/models` with a 200-model cap and a 128-byte id cap (the
    `agent_api_keys` limits, `MAX_LISTED_MODELS`), a response-body size cap, and
    every id passed through `validate_model_name`: an id that fails it is hidden,
    never offered. An id becomes argv (`--model`), a path (the vibe home), TOML
    (`vibe_local_config` quotes it with `format!`) and a catalog slug, so the
    allowlist is the injection defence.
  - endpoint probe with `OPTIONS`/`POST` on an empty body, judged on status codes
    only
  - `capabilities` = `Unsupported` except what `/v1/models` carries
- `llama_server.rs`, `lmstudio.rs`, `lemonade.rs`: native model management, with
  routes from the survey table. The engine-identity probe:
  - llama-server: `/props`
  - LM Studio: `/api/v1/models` shape
  - Lemonade: `/api/v1/health`
- **Transport:** the bounded plaintext client from `ollama_client` (`connect_ollama`,
  `OLLAMA_CONNECT_TIMEOUT` 4 s, `ollama_http_at`) is factored into a neutral
  `http_local` helper, with the generalized owner gate (decision 3) and a body-size
  cap for the new kinds. Ollama's behaviour is unchanged; the `#[cfg(test)]`
  hooks `test_http`/`test_tags` stay Ollama's, and `http_local` gets its own.
- `commands/local_runtime.rs`, all
  `#[cfg_attr(feature = "desktop", tauri::command)]`, `Ctx`-only. Sync commands
  that do network I/O are `async` over `*_blocking` bodies:
  - `list_local_runtimes`, `add_local_runtime`, `remove_local_runtime`,
    `probe_local_runtime`
  - `list_runtime_models`, `load_runtime_model`, `unload_runtime_model`
  - Phase 4: `pull_runtime_model`, `delete_runtime_model`,
    `start_local_runtime`, `stop_local_runtime`

  Each needs a `command_class` row, and `commandClasses.ts` is regenerated.
- `local_drivers.rs`: `LocalDriver` gets a per-runtime wiring table next to
  `launch_sub`/`fallback`. `list_local_drivers` takes the runtime id and answers
  `available` with a reason.
- `services/launch_prep.rs`, `services/agent/agent_privacy.rs`,
  `terminal/mod.rs`:
  - `PtyOptions.local_runtime` (decision 8) is read in `launch_prep::prepare`. It
    sets the runtime's env and config (the OpenCode inline provider, the Claude
    env, the Codex provider block, the vibe home) from `runtime_for(id)`, and
    refuses an unknown id.
  - **A locked project refuses any spawn that carries a runtime id**, in the
    `agent_privacy::gate` (first thing in `prepare`), before `vet`. `vet` already
    refuses every line `identify_local_launch` cannot name; the explicit check
    adds the "names the runtime" message (decision 6). `apply`, `PROVIDER_ENV` and
    `CUT_VERIFIED_DRIVERS` are untouched: `PROVIDER_ENV` already covers
    `ANTHROPIC_*`/`OPENAI_*`, so it needs no new runtime variables.
  - `agent_privacy::local_vibe_launch` accepts a vibe home only when its
    `config.toml` is byte-for-byte `vibe_local_config` and its leaf is
    `<alias>[.<key>]`; a runtime's home and config differ on both, so it returns
    `None`, `root_mcp::grant_root` hands that tab no lane token
    (`is_local_model && launch.is_none()`), and no runtime address ever becomes a
    `LocalModel` session's `endpoint`. A test pins it (decision 5).
- **Resume:** `services/agent/agent_session.rs` special-cases `cmd == "ollama"`
  (`resolve_agent_session`, `local_claude_launch`). The direct Claude form is
  `cmd == "claude"`, so it takes the ordinary `resolve_claude_session` path, and
  `claude_transcript_roots` already lists the local-model home. On the frontend
  `resumeArgsOf` (`stores/tabs/tabKinds.ts`) treats `cmd === "ollama"` as the
  launcher form; direct Claude resumes through `RESUMABLE_AGENTS.claude` after
  the launch args, and `localDriverKeyed`/`localLaunchTabSpec`'s `keyed` test is
  widened to it. Codex is not keyed today (no `sessionId`, so not
  `isResumableAgentTab`) and stays that way. Restoring a tab re-checks the runtime
  still exists. Otherwise the restored tab shows "runtime removed" and does not
  start.

### Frontend

- **Models view: a tab per provider (U3b).**
  - Today `components/models/ModelsView.tsx` has two tabs:
    `ModelsSection = "models" | "ollama"` in `stores/modelsOverlay.ts`,
    `OllamaPanel`, and the hub sections in `ModelsHubSections.tsx`.
  - Each added runtime becomes a tab after Ollama:
    `Models · Ollama · <runtime label> · …`.
  - `ModelsSection` widens to ``"models" | "ollama" | `runtime:${id}` ``. A
    persisted or deep-linked id that no longer exists falls back to `"ollama"`.
  - A trailing **"Add runtime…"** tab-strip entry offers a kind picker, a
    suggested port and a Probe button.
  - A runtime tab is the new `components/models/RuntimePanel.tsx` (on the shared
    settings card, per the add-menu skill; it does not grow the 1,939-line
    `ModelsHubSections.tsx`). It holds:
    - a status line with kind, address, probe state, engine version and Remove
    - the model rows (below)
    - Phase 4's download and start/stop
  - The tab label is the runtime's `label`, or its kind name, through i18n.
- **Dropdown: providers side by side (U3b).**
  - Today `LocalModelsSection` (`ModelsHubSections.tsx` ~855, `layout="menu"`)
    renders one unnamed Ollama block: the "Local Models" header, "Manage local
    models…", the update check, then the `is-sub` **Running** and **On disk**
    lists.
  - It becomes a provider list under the same "Local Models" header. First
    Ollama's block, unchanged except for an "Ollama" provider sub-label. Then one
    sibling block per added runtime, built by a new `RuntimeModelsBlock`
    (`components/models/RuntimeModelRows.tsx`), with the same shape:
    - a provider sub-label with a status dot
    - a door ("Manage <label>…") that opens that runtime's Models-view tab
    - Running and On disk sub-lists where the runtime reports residency, else
      one list
  - A runtime that is down shows its block with a "not running" line. It is
    never hidden, so the user can see it is there.
  - `LocalModelMenu.tsx` passes the runtimes down. Its order, Agents → Local
    Models → Machine, is unchanged.
- **The + menu is unchanged (U3).** `components/tabs/localModelGroup.ts` and
  `useAddTabMenuData.ts` keep their single Ollama Tabs-model group.
- **Runtime model rows (U3, U4)** live in the runtime's dropdown block and in
  its Models-view tab. Both use one shared row component,
  `components/models/RuntimeModelRows.tsx`.

  Each row shows the model, its resident state, and Load/Unload where the
  runtime supports them. It also has an **"Open with …"** fly-out on the shared
  menu frame (add-menu skill):
  - The fly-out lists the drivers that the per-runtime `list_local_drivers`
    answers.
  - A driver that cannot run says why, as `needs_tools_unsupported` does.
  - Picking one opens the tab in the window's **current scope** (project, root
    console or box, U5) through `localLaunchTabSpec` / `vibeLocalTabSpec`, with
    `runtimeId` on the tab.
  - In a local-models-only project the fly-out is disabled with that reason
    (U2).
  - A runtime that is down shows a "not running" hint. v1 never starts one
    (decision 9).
  - Residency is read only while the dropdown is open or the Models view is
    visible (`PaneVisibleContext`), on demand, never on a timer. There is no GPU
    gate: a runtime reports no VRAM figure, so there is no `cpu`/GPU wording.
- **Root console and boxes (U5).**
  - The root console's local-model switch is `root_excluded_models` (read in
    `useAddTabMenuData.ts`, keyed by Ollama model name). A runtime model is
    switched off there by an additive entry `<runtimeId>/<model>`. Old entries
    stay as they are, so the persisted list round-trips.
  - Box and root tabs use their scope's agent home (`services::agent_home`) like
    any local tab. The Codex provider block and catalog (decision 7) live in
    that scope's local-model home, keyed by runtime.
  - A runtime's vibe home is `vibe_local/<id>.<alias>`, **shared across scopes**
    (user, 2026-12-04), as Ollama's `vibe_local/<alias>` is in unlocked
    projects. A per-scope home comes with Phase 6, when runtimes become
    eligible in local-models-only projects (Ollama's locked form is
    `vibe_local/<alias>.<project key>`).
- `lib/agents/localTabSpec.ts` (the one builder for `TabBar`, `NewTabMenu` and
  `MobileBridgeHost`): `localLaunchTabSpec` and `vibeLocalTabSpec` take `runtimeId`,
  set `localRuntime` on the tab and `runtimeId` in `localLaunch`.
  `ensure_ollama_running` runs only for Ollama. The tab types are in
  `stores/tabs/types.ts` (`LocalLaunch`, `TabEntry`), persisted by
  `stores/tabs/savedLayout.ts`/`tabEntries.ts`; `lib/agents/localDrivers.ts` gets
  the optional argument.
- `components/layout/LocalModelMenu.tsx` (the 🧠 menu): load and unload per
  runtime where supported, otherwise a disabled entry with the reason. It follows
  `stores/agents/ollamaActivity`'s Ollama events today; a runtime's load is an
  awaited command with its own busy state.
- `lib/projects/localModelsOnly.ts` hides non-Ollama rows in locked projects. The
  TS/Rust driver-list parity test is extended.
- **i18n:** every new string goes in `src/lib/i18n/en.ts`, which holds every key.
  Every new surface gets an `UntestedTag` and a row in `src/lib/untested.ts`.

### Phone (Phase 5)

- `services/mobile_control/local_models.rs` adds a `runtime` field per model.
- `mobile-web/src/screens/LocalModelsSheet.tsx` groups models by runtime.
- `NewTabSheet.tsx` local rows carry `runtimeId`.
- Raw URLs never cross the browser API: the phone sees the runtime label and id
  only (the `mobile_control` invariant).
- The phone's work runs in the window over the desktop bridge
  (`lib/mobileLocalModels.ts`, `components/mobile/MobileBridgeHost.tsx`, which
  also builds local tabs through `localLaunchTabSpec`); the sidecar only shapes
  answers (`protocol.rs`'s `MobileLocalModel`). The sidecar's model-reference
  charset (`MAX_MODEL_REF` 200 bytes, `[A-Za-z0-9._:/@-]`) is the desktop's
  `validate_model_name`: a runtime id outside it is hidden on the phone too, never
  admitted by loosening the check. `pull` and delete stay desktop-only.
- Rebuild with `npm run mobile:bundle`.

## Security notes

- **The renderer and the phone pick a runtime id only.**
  - The base URL, port and launch argv are rebuilt from `settings.json` in the
    backend.
  - A request naming an unknown id is refused.
  - A project folder can never contribute a runtime: `project.json` is
    attacker-controlled.
- **The owner gate applies to every runtime.**
  - A listener on the runtime's port owned by another user, or by a fenced
    process, is refused like Ollama's (`loopback_owner::judge`).
  - The per-runtime `listener_uid` replaces `ollama_listener_uid` for that
    runtime only.
- **The `openai_compat` kind is labelled "not verified local"** in the menu.
  - It never satisfies a locality check (decision 5).
  - Hosted-proxy endpoints are exactly what it cannot rule out.
- **Fenced agents reach a loopback runtime only through the fence's network.**
  - Unlocked tabs keep the network, so this works as Ollama does today.
  - Locked projects are out of scope until Phase 6.
- **A runtime's answers are another process's text.** Model ids, capability
  fields and error bodies are length-capped and charset-checked before they reach
  argv, a path, TOML, JSON config or the UI; an error's text never crosses the
  phone API.
- **Config stays in Tabtivity's own homes.** A runtime's provider blocks live in
  the scope's local-model home and the vibe home, written by the backend at
  spawn. The `agent_global` layer is not involved, and nothing is written into
  the app's own config of OpenCode, Codex, Claude Code or LM Studio.
- **No key is ever stored for a local runtime.**
  - Claude's `ANTHROPIC_AUTH_TOKEN` and OpenCode's `apiKey` get a fixed
    placeholder.
  - A runtime that demands a real key is a cloud-shaped endpoint and belongs in
    the custom-endpoint rows.

## Steps

**Phase 0 — measure on this machine (no code; results go to
`docs/context/local_runtimes.md`).** Install llama.cpp (Vulkan build), `llmster`
and Lemonade in a scratch location. For each, record:

- the default port
- the exact JSON of model listing, capabilities, `/props` or `/health`
- which of `/v1/messages`, `/v1/messages/count_tokens`, `/v1/responses` and
  `/infill` answer
- whether Claude Code, Codex, OpenCode and vibe complete one tool-calling edit
  on `qwen3-coder` (or the nearest GGUF) through the direct wiring in decision 7
- 890M placement and tok/s against Ollama ROCm on the same GGUF and prompt. This
  also answers the open Vulkan-vs-ROCm question
  (`project_ollama_ttft_hybrid` memory).
- whether a runtime reports residency and GPU placement at all (the model rows'
  Open-with state needs "resident or auto-loads", Design → Frontend), and whether `/v1/models`
  or the native listing marks local weights (decision 5)
- what `ollama launch claude` and `ollama launch codex` set (env, flags, files),
  as the reference for the direct Claude form and for Codex's provider block
- the Codex provider block: that the local-model home's `config.toml` takes it and
  that `agent_global`'s merge at spawn (`agent_home::prepare_local_model_home`)
  neither overwrites nor reorders it
- whether Claude Code starts with only `ANTHROPIC_BASE_URL` + a placeholder token
  in a local-model home with no login (onboarding, the first-run prompts)

This is where every *unverified* survey claim gets confirmed or dropped. If a
runtime fails the agent check, it drops to `openai_compat` in v1.

**Phase 1 — the seam and the generic kind.**
- `services/local_runtime/{mod,ollama,openai_compat}.rs`, the `http_local`
  extraction and the neutral owner gate (decision 3).
- The `local_runtimes` settings key (Rust and TS types) with a round-trip test,
  including an absent key and an unknown kind.
- `commands/local_runtime.rs` (list, add, remove, probe, list models), with
  command classes, `generate_handler!` rows and the regenerated
  `commandClasses.ts`.
- The per-runtime Models-view tabs (`RuntimePanel.tsx`, `ModelsSection` `runtime:<id>`) and "Add runtime…", and the runtime sibling blocks in the dropdown's Local Models section with the "Ollama" sub-label (U3b).
- Tests: an Ollama-delegation parity test, URL validation at read, owner-gate
  refusal (Linux) and the neutral `describe` wording, an unknown-kind refusal, a
  refusal under `is_server()`, and an id of `ollama` refused.
- Gates include the daemon build (`cargo test -p tabtivity --no-default-features
  --lib`, both clippy variants): the new service modules and command rows are in
  it from this phase on.

**Phase 2 — native adapters.**
- `llama_server.rs`, `lmstudio.rs`, `lemonade.rs`: list, capabilities, resident,
  load, unload, metrics parse, and the identity probe.
- Recorded JSON fixtures from Phase 0 drive the tests.
- 🧠 menu load and unload per runtime.

**Phase 3 — agent tabs on other runtimes.** Three agent steps (C1–C3).
- C1, vibe + OpenCode and the carrier: the per-runtime driver table, the
  `PtyOptions.local_runtime` carrier (Rust and TS), the generalized OpenCode and
  vibe configs, the runtime-aware `local_launch_line_ok`/`local_launch_ok`/
  discovery gate, refusal in locked projects, the `local_vibe_launch` and
  `Identity::endpoint` pins of decision 5.
- C2, Claude Code + Codex: the direct Claude form (env, timeouts, no `--` tail,
  resume), the Codex provider block and per-runtime catalog.
- C3, frontend: `RuntimeModelRows.tsx` with the "Open with …" fly-out in
  the dropdown's runtime blocks and the runtime Models-view tabs (U3, U3b, U4), opening in the current
  project, root console or box (U5, `root_excluded_models` entries
  `<runtimeId>/<model>`). It also covers `localLaunchTabSpec` and
  `vibeLocalTabSpec`, tab types and persistence, `resumeArgsOf`/keyed, the
  disabled state in locked projects, and the "runtime removed" restore state.
  The + menu (`localModelGroup.ts`) is not touched.
- **C3 starts only after Phase 0 shows at least one runtime passing the agent
  check** (decision 7). Otherwise the fly-out would offer rows nobody has seen
  complete an edit.
- Tests:
  - `local_launch_line_ok` accepts exactly the new forms and refuses a URL in
    the argv
  - `identify_local_launch` names no runtime line, and `vet` refuses one
  - a runtime's vibe config is not a `local_vibe_launch`, and no runtime address
    reaches a `LocalModel` identity
  - restoring after a runtime is removed is refused
  - the TS/Rust driver-list parity test

**Phase 4 — install, start and download.**
- One-click install tabs per kind. These follow the install-fence rule (AGENTS.md
  Invariants, `docs/install_fence_plan.md`), applied to runtimes as to agent CLIs:
  - **llama.cpp:** the upstream release archive is downloaded and unpacked inside
    `services::install_fence::wrap` into
    `<runtime install root>/llama.cpp/<version>`, the runtime install root being
    `<state_dir>/local-runtimes/install`, not the agents' install root.
    - user, 2026-12-04: separate runtime install root (only a runtime install
      fence writes it; agent fences and agent-CLI installs never see it).
    - The backend spawns it by absolute path.
    - It is never on `effective_path` or `paths::agent_launch_path`: agents reach
      a runtime over HTTP only, never as a program.
  - **LM Studio `llmster`:** upstream's user-level `install.sh` runs inside
    `install_fence::wrap` with the runtime install root as its home. It therefore lands
    under Tabtivity's state, not in the user's `~/.lmstudio` ("never edits
    another app's paths"). If the user already has LM Studio, it is
    connect-only. Phase 0 checks that the installer honours `HOME`. If it does
    not, `llmster` is connect-only in v1.
  - **Lemonade:** the deb/PPA needs root. Like Ollama's install, it runs as a
    visible `sudo` install tab outside the fence and gets a row in
    `docs/threat_model.md`, which is not fencing.
  - **Version probes** of a runtime binary Tabtivity installed
    (`llama-server --version`, `lms version`) go through `wrap_probe`, never a
    bare host spawn. The HTTP identity probe is unaffected.
- `start_local_runtime` / `stop_local_runtime` for a Tabtivity-owned process,
  with `RunEvent::Exit` teardown. `OWNED_SERVER` is one slot
  (`Option<OwnedServer>`, Ollama's) torn down by
  `commands::ollama::shutdown_owned_server` in `lib.rs`'s exit arm; runtimes get a
  per-id list beside it, spawned with `paths::spawn_reaped` from the backend
  (never from a shell tab, which would put it in a fence's pid namespace and make
  the owner gate refuse it as `Fenced`), their pids passed as `trusted_pids` to
  the owner gate, and one more call in the same exit arm.
- The install tab runs upstream's own installer and writes nothing of ours into
  the app's paths; `lms server start` takes its port as an argument.
- `pull_runtime_model` with progress events (llama-server router, LM Studio
  download, Lemonade pull) and `delete_runtime_model` where the API has one.

**Phase 5 — phone.** As in Design → Phone.

**Phase 6 — later, its own security round (not in this run).**
- Locked-project eligibility for native kinds: lane routes per runtime, a
  parser-differential review, `CUT_VERIFIED` per driver and runtime, and a
  locality attestation.
- Then mail, next-prompt and autocomplete on llama.cpp (`/infill`; see the
  `todo/group-m-viewers.md` llama-server item).

## Not in v1

- Pi, Cline, Droid and OpenClaw on non-Ollama runtimes.
- Runtimes on remote machines (`docs/host_models_plan.md` covers Ollama there).
- The hosted daemon.
- vLLM/SGLang lifecycle management. They are reached as `openai_compat` only.
- An LM Studio GUI integration.
- The `ollama_host` / `ollama_allow_remote_host` UI (201a's open item). Ollama's
  Models-view tab could host it later.

## Verification

- **Backend edits:** run `npm run backend:stale` after each backend step and
  report it; never restart the app. A phone-facing step also runs
  `npm run mobile:bundle`.
- **Gates:** `scripts/gates.sh` per agent step, including the daemon build from
  step A1 on (the new service modules and `command_class` rows are in it).
  `git diff --check` and `scripts/brand-check.sh` at the end.
- **Live click-through (never run by an agent; the user does it):**
  1. Models view → "Add runtime…" → LM Studio → Probe shows the version and
     model count. An "LM Studio" tab appears next to the Ollama tab.
  2. The header Models dropdown's Local Models section shows an "Ollama" block
     and an "LM Studio" block beside it. A model's
     "Open with …" offers OpenCode and Claude Code, and Pi says why it is not.
     The + menu is unchanged.
  3. Open Claude Code on an LM Studio model, ask for a one-line file edit, and
     see it land.
  4. Quit and reopen: the tab resumes against the same runtime.
  5. Remove the runtime, reopen: the tab says "runtime removed" and does not
     start.
  6. Open a local-models-only project: the runtime rows' "Open with …" is
     disabled with the reason.
  8. In the root console and in a box, "Open with …" opens the tab there. A
     runtime model switched off for the root console is not offered there.
  7. On llama-server, load and unload from the 🧠 menu, and see the runtime's
     resident list follow.
- Each pill gets `✅/❌ Works on <P>` boxes in a new `todo/group-s-agents.md`
  item replacing #201b–d, once the user asks for todo entries.

## Organisation

**Shape: mixed risk.** There are eight agent steps (reviewed 2026-12-03; the first
draft had five, and A and C were each over ~3 large files and ~1.5 days). Phase 0
is one manual run with the user, and Phase 6 is out of this run. The steps run
serially in one worktree, because A1 → B → C1 → C2 share the trait and settings,
C3 needs C1's carrier, and D and E depend on C. There is a per-step reviewer
(finder + verifier, no shared context) after C2, covering C1 and C2, the
security-bearing steps (the launch allowlist, the carrier, env, vibe and
identity pins, resume). The final review covers the rest. At most two subagents
run at once.

| Agent step | Plan sections | Main files |
|---|---|---|
| A1 — seam + generic kind (backend) | Phase 1 | `services/local_runtime/{mod,ollama,openai_compat,http_local}.rs`, `services/ollama_client.rs` (owner-gate extraction), `services/loopback_owner.rs` (wording), `commands/local_runtime.rs`, `schema/settings.rs`, `services/command_class.rs`, `lib.rs`, `src/types/index.ts` |
| A2 — runtime tabs + dropdown blocks | Phase 1 | `src/components/models/{RuntimePanel,RuntimeModelRows}.tsx` (new), `ModelsView.tsx`, `ModelsHubSections.tsx` (`LocalModelsSection` provider list), `stores/modelsOverlay.ts`, i18n, `untested.ts` |
| B — native adapters | Phase 2 | `services/local_runtime/{llama_server,lmstudio,lemonade}.rs`, `src/components/layout/LocalModelMenu.tsx` |
| C1 — carrier, vibe, OpenCode, allowlist | Phase 3 | `terminal/mod.rs`, `services/local_drivers.rs`, `services/launch_prep.rs`, `services/agent/agent_privacy.rs`, `services/terminal_service.rs`, `services/mobile_control/discovery.rs`, `commands/ollama.rs` (runtime arguments) |
| C2 — Claude + Codex (+ reviewer: finder + verifier over C1 and C2) | Phase 3 | `services/local_drivers.rs`, `services/launch_prep.rs`, `services/agent/agent_session.rs`, `services/agent/agent_home.rs` |
| C3 — frontend wiring | Phase 3 | `src/components/models/RuntimeModelRows.tsx` (new), `src/components/layout/LocalModelMenu.tsx`, `src/lib/agents/{localTabSpec,localDrivers}.ts`, `src/lib/projects/localModelsOnly.ts`, `src/stores/tabs/{types,tabKinds,savedLayout,tabEntries}.ts`, `src/components/terminal/TerminalView.tsx` |
| D — install/start/download | Phase 4 | `commands/local_runtime.rs`, install-tab specs, exit teardown in `lib.rs` |
| E — phone | Phase 5 | `mobile_control/local_models.rs`, `protocol.rs`, `src/lib/mobileLocalModels.ts`, `MobileBridgeHost.tsx`, `mobile-web/src/screens/{LocalModelsSheet,NewTabSheet}.tsx` |

Shared hot files (i18n dictionaries, filemaps, `command_class` +
`commandClasses.ts`, `untested.ts`) are edited by the step that needs them. This
is safe because steps run serially. Every step adds or updates its rows in
`docs/filemap_backend.md`/`docs/filemap_frontend.md` (one line each).

## Review notes (2026-12-03)

Reviewed against the `develop` working tree. No "Fixed decision" was undone.

**Added after the review (2026-12-03, AGENTS.md install-fence rule):** Phase 4's
runtime installers and version probes follow `services::install_fence`, as agent
CLIs do. Lemonade's root install is a visible `sudo` tab with a threat-model row,
as Ollama's is.

**What the review changed**

- Fixed paths: `agent_privacy`, `agent_session` and `agent_api_keys` are under
  `services/agent/`; `LocalModelMenu.tsx` is under `components/layout/`.
- Decision 2: `local_runtimes` is a typed field in Rust and TS, validated at read
  (the renderer can write it through `patch_settings`), written with `patch_json`
  and `rev += 1`, unknown kinds kept on disk, id `rt-<random>` and never `ollama`.
- Decision 3: the owner gate is Ollama-specific today (`named_listener_uid`,
  `OWNED_SERVER`, `ollama_listener_uid` in the refusal text); it needs a neutral
  `owner_gate_for`. Linux-only, as Ollama's, and a fenced listener is refused.
- Decision 5: Lemonade speaks `/api/tags`, so the Ollama gate must never be asked
  about a runtime address; a runtime tab never fills `Identity::endpoint`.
- Decision 7: Claude Code has no direct form today (everything keys on
  `cmd == "ollama"`); Codex's provider block moved from argv to the local-model
  home, because decision 8 forbids a URL in argv; vibe homes and Codex catalogs
  are per runtime; `launch_prep` injects Ollama's loaded-models OpenCode config
  into every OpenCode spawn, so a runtime tab builds its own.
- Decision 8: `identify_local_launch` cannot know a runtime id (argv only) and
  stays Ollama-only, which is how `vet` refuses runtimes in locked projects. The
  carrier (`PtyOptions.local_runtime`, `TabEntry.localRuntime`,
  `localLaunch.runtimeId`) was missing, and `local_launch_ok`, `keep_valid_local_launch`
  and the discovery gate are not "unchanged".
- Decision 12: dropped `MODEL_ARG` rows (the table is for `core` commands that
  reach the shared Ollama; its test would fail for an `admin` command); an
  unsaved-URL probe is `admin`; every command refuses on a server.
- Frontend: `localModelGroup.ts` is one group around the single Tabs model with a
  GPU gate, not a model list, so a runtime gets its own group and its own gate;
  `ModelsView` is a two-tab view, so Runtimes is a third tab in a new file.
  (Superseded by U3b: a tab per runtime next to Ollama.)
- `OWNED_SERVER` is a single slot; Phase 4 needs a per-id list, backend spawns
  (not shell tabs) and the same exit arm.
- Phone: the sidecar's model-ref charset is `validate_model_name`; ids outside it
  are hidden. Bridge files added to step E.
- Steps A and C were over the ~3-large-file limit: now A1/A2 and C1/C2/C3 (eight
  agent steps, serial). The daemon-build gates apply from A1, not only Phase 3.
- Phase 0 additionally measures residency reporting, `ollama launch`'s own env,
  the Codex home config and Claude's no-login start.

**Questions for the user: answered 2026-12-03** (see "Decisions (answered by
the user)")

1. How models are picked: not in the + menu at all (U3). The rows go in the
   local model menu and Models view, with "Open with …" (U4).
2. Root console and boxes: everywhere from v1 (U5).
3. C3 waits for Phase 0's agent check: yes. This was my decision as a routine
   ordering; it is recorded under Phase 3.

**Could not verify**

- Everything about the third-party runtimes (ports, JSON shapes, endpoints):
  Phase 0 by design.
- That the local-model home's Codex `config.toml` takes a provider block and
  survives the `agent_global` merge, and that Claude Code starts with only a base
  URL and placeholder token in a no-login home: both are Phase 0 items.
- That `localModelOffInRoot` and the box scopes behave with a second group
  (question 2); no live run, per AGENTS.md.
