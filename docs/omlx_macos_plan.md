# Make oMLX the default local runtime on Apple Silicon

Proposed 2026-12-22 · Desktop macOS

**Status, 2026-12-23.** [Step 2 setup](context/local_runtimes.md#managed-omlx)
is experimental. Installation, lifecycle and the test model still need a
live Apple Silicon check. Model qualification, routing and the default
switch are pending. Ollama remains the default.

**Goal.** On a supported Apple Silicon Mac, a new user opens Models, sees
oMLX first, chooses a model that fits, and opens a working local coding tab
without installing Homebrew, managing a server or handling an API key.
Ollama remains one click away. Existing users keep their selections.

The first switch covers setup and new local agent tabs. The second covers
built-in tasks as each gains an equivalent implementation. A Mac with only
oMLX installed must clearly show which tasks are available. Never start a
second server or send a request to a different provider to hide a missing
capability.

## What changes for users

| Situation | Proposed behavior |
| --- | --- |
| New desktop profile on a qualified Mac | Recommend managed oMLX. Show the model, download size, estimated memory, cache policy and an Ollama alternative before installing anything. Allow Skip. |
| Existing profile, including one with no recorded preference | Keep today's defaults, saved runtime order and autostart behavior. Offer **Use oMLX** in Models. Never reinterpret an absent new setting as consent to migrate. |
| Mac already running a separate oMLX | Offer **Connect existing** explicitly. Keep the existing sub-key workflow. Never adopt the process, its configuration, models or credentials. |
| Intel, unqualified OS or hardware, unavailable install fence | Offer Ollama first with the reason. No oMLX download. |
| Linux, Windows, hosted server or connected machine | Keep existing behavior. A Mac viewing a remote host cannot change that host's default. |
| Selected runtime stopped, missing or broken | Offer Start or Repair where applicable, Retry, and an explicit switch. Preserve the choice and pending input. Never replay a prompt automatically. |
| Local models only, or a task requiring verified local execution | Apply the existing policy before considering the preference. Keep the eligible Ollama path until the specific oMLX path passes the same checks. Explain any unavailable task. |

**Switching back** changes future unpinned launches. Existing tabs, resumes,
scheduled launches with an explicit target, project restrictions and role
assignments keep their original runtime and model. Keep both model stores.
Removing a runtime shows affected selections and offers reassignment or
clearing them. Deleting model data is a separate, confirmed action.

## Starting point

- [Current adapter and measurements](context/local_runtimes.md#omlx-macos).
  The Mac adapter was written against 0.8.6rc1 source with synthetic tests.
  It already probes, joins aliases with engine ids, lists, loads and unloads
  models, and participates in speed tests and agent launches. Reuse it.
  Users manage their external installations and downloads in oMLX itself.
- [Existing runtime decisions](local_runtimes_plan.md#decisions-answered-by-the-user-2026-12-03).
  Change Ollama-first ordering only where the new selection applies. Keep the
  sibling provider blocks, one tab per runtime and per-model Open with actions.
  The current `other_runtimes` experiment also controls remote connections.
  Turning it on globally would expose unrelated features.
- [Upstream 0.8.8 release](https://github.com/jundot/omlx/releases/tag/v0.8.8)
  provides separate macOS 15 and 26/27 downloads. Treat this as a candidate
  for testing. Qualify specific builds and OS combinations before pinning.
  [Upstream capabilities](https://github.com/jundot/omlx#readme) include
  continuous batching, persistent SSD prefix caching and optional remote
  prefill. Measure the first two and explicitly exclude the third from managed
  inference. Compare against [Ollama with MLX](https://ollama.com/blog/mlx)
  where supported.

## 1. Prove the Mac path before building the default

Use a real Apple Silicon Mac with a disposable profile. Record OS, chip,
memory, exact builds, model revision, quantization and context length.

1. Compare the candidate's APIs with the adapter using the
   [third-party checklist](third_party_update_checklist.md#2b-local-runtimes-llamacpp-lm-studio-lemonade).
   Capture sanitized fixtures for health, engine version, both model lists,
   aliases, hidden and non-chat entries, residency changes, auth failures and
   distributed models. Replay them in `local_runtime/native_tests.rs`. Keep
   synthetic tests for errors that cannot be reproduced reliably.
2. Verify streaming, cancellation, tool calls and a second turn on real
   drivers. Exercise Chat Completions, Claude Messages and Codex Responses
   separately. Require a tool result to reach the next turn. Check actual
   context reporting, compaction, restore and two simultaneous tabs.
3. Prove a headless server can run entirely under app-owned state with
   isolated settings, model directory, cache and credentials. Try the
   upstream distribution inside the existing macOS install fence first.
   Verify signatures, sandboxed extraction, startup without GUI setup,
   shutdown and an offline restart. If that package requires a global
   install, evaluate a pinned self-contained headless build with reviewed
   dependencies, licenses and signing. Never modify another app's files.
4. Record the results and exact commands in `context/local_runtimes.md`.
   If packaging or isolation fails, retain connect-only support and the
   Ollama default. Publish the specific missing capability in the handoff.

## 2. Add a managed installation alongside external connections

Extend `services/local_runtime/{mod,install,version,process,omlx}.rs` and
`commands/local_runtime.rs`. Keep the existing `omlx` kind. Distinguish a
managed instance created by a dedicated backend operation from a saved
external address. Old records always mean external. Never infer ownership
from port 8000, a settings flag alone or a successful health check.

- **Install and update.** Reuse the one-click fenced installer and progress
  events. Select a pinned artifact by native hardware and OS from the backend,
  including a translated app on Apple Silicon. Download and verify the digest
  and signer in staging. Activate only a complete, validated version under
  `<state>/local-runtimes/install`. Keep the last working build until a health
  check succeeds. Serialize updates against starts. Test cancellation, bad
  signatures, low disk space, interrupted upgrades and rollback.
- **Start and stop.** Launch only the verified executable by absolute path,
  with isolated HOME and private per-instance state outside the install
  tree. Bind locally, handle port conflicts without adopting the listener,
  deduplicate concurrent starts, bound readiness waits and reap owned
  descendants on stop or exit. Reuse the process registry and busy guards.
  Start on demand. A saved preference alone triggers no work at app launch.
- **Manage models.** Start with a small reviewed catalog of MLX models
  qualified for tools and realistic context sizes. Pin revisions and verify
  files. Recommend a model only after budgeting for weights, context,
  concurrent requests, OS and editor headroom. Show required disk space and
  allow cancel, retry and deletion of owned models. Stage downloads outside
  the live directory and publish atomically. Reject remote code, unexpected
  files and paths escaping the model root. Never translate an Ollama tag into
  an assumed equivalent or silently duplicate its weights.
- **Prefer isolated downloads.** Use a separate fenced downloader into the
  managed store and verify that the server discovers the finished model.
  If a restart is necessary, defer it until idle with the user's agreement.
  If management needs the upstream admin API, confine it to narrow backend
  operations on the owned instance. No generic proxy or user-supplied path.
  External connections retain their existing management limits.

## 3. Establish what stays on the Mac

Treat these as release tests for the managed path. Track the existing
listener and saved-key issues in [threat model rows 170 and 174](threat_model.md).

- Give the managed child a fresh credential per start through a private
  channel. Keep admin authority out of agent tabs, renderer state, argv,
  logs and settings. Give each tab a revocable inference-only grant through
  an app-owned relay. Allow only the required inference routes and selected
  model. Refuse management, arbitrary endpoints and server-side MCP tools.
- Prove the relay and backend can identify the owned child on every new
  connection, for example via private inherited IPC or authenticated
  transport. A health response only identifies the protocol. On exit,
  invalidate grants and close streams. Test port reuse before and after a
  tab opens. Fix external `vet_for_tab` accepting an absent listener before
  giving out a saved key. Passive refresh must never prompt for Keychain
  unlock. Keep external keys in the OS keychain and request only sub keys.
- Run managed inference with outbound networking denied and no remote
  prefill, distributed execution, external engines, model downloads or
  inherited user configuration. Verify offline operation and rejection of
  attempted outbound requests. Separate installation networking from
  inference. Keep external oMLX locality unverified.
- Treat persisted prompt caches as sensitive. Start with memory-only caching
  and no prompt logging. Verify this on disk after exit. Offer bounded SSD
  caching only after verifying isolation, retention and clearing, with a
  visible opt-in, size limit and Clear cache action. Benchmark both modes.
- Keep `agent_privacy`, restricted-project launch checks, root exclusions
  and mail preflights intact. Extending Local models only requires separate
  checks for the agent, tools and network policy as well as the inference
  process. Preserve the existing platform limits on Cut network.

## 4. Make the preference drive actual launches

1. Add a backend capability result for this desktop and a typed default
   selection in `schema/settings.rs` and `src/types/index.ts`. Distinguish
   legacy profiles, an automatic recommendation for a genuinely new profile,
   explicit Ollama and a saved runtime id. Initialize the automatic mode only
   in fresh-profile creation after import decisions. On ambiguous state,
   preserve legacy behavior. Store model picks as a runtime identity plus
   model id. Keep `ollama_model` and `ollama_roles` readable and unchanged.
   Commit the selected pair only after install, model load and a small
   synthetic inference succeed. A cancelled setup leaves the previous
   selection intact. Reopening setup resumes from the last completed step.
2. Resolve policy and capability first, then explicit launch or restored
   selection, task pin, default model and finally setup. A forbidden or
   missing explicit choice returns a reason. Validate ids on read and again
   at spawn. Use dedicated settings writes with revision checks and preserve
   unknown fields. Keep endpoints and credentials out of launch records.
3. Separate managed oMLX visibility from `lib/agents/otherRuntimes.ts`.
   Expose only the qualified managed option outside the experiment. Keep
   manually added servers, machine discovery and unattended connections
   behind their existing controls. Test with the experiment both off and on.
4. Apply the same result to `ModelsView`, `RuntimeInstallCards`,
   `RuntimeManage`, `LocalModelMenu`, `ModelsHubSections`, the + menu and
   settings. Preserve explicit deep links. Offer **Make default** on a model
   and show which tasks it serves. Prevent the sole-resident Ollama shortcut,
   autoload and install prompts from overriding an oMLX choice.
   Honor explicitly configured Ollama autoload entries independently.
5. Reuse `runtimeOpen.ts`, `local_runtime/launch.rs` and driver capability
   checks. Resolve the saved runtime id again on restore. Update the desktop
   phone bridge and both phone pickers together. Use the paired desktop's
   eligibility and opaque ids only. No raw address, path, key or install
   authority crosses to the phone.
6. Ship localized strings, settings search, help in `docs/help/local-models.md`,
   file map updates and untested tags with each UI change. Distinguish
   managed and external instructions. Keep the existing tags until confirmed.

## 5. Move built-in tasks one at a time

Introduce a small backend interface for a task's required operations and
capabilities. Keep the Ollama implementation and its refusal reasons. Add
oMLX behind the same contract. Audit both Rust and TypeScript readers of
`ollama_roles` and `ollama_model`, including background jobs.

| Task | Required before routing to managed oMLX |
| --- | --- |
| New local agent tabs | Verified driver, streaming, tool round trip, cancellation, restore, root exclusions and correct runtime after switching defaults |
| Code and prose completion | Match insert or chat semantics, suffix handling, stop rules, latency budget, cancellation and Unicode. Offer code insertion only on a verified model and template. |
| Next-prompt suggestions and draft continuation | Equivalent locality checks, warm-up, per-session isolation, cancellation and suppression of stale results on desktop and phone |
| Mail assistance and reply completion | Existing mail consent, verified local inference, no persistent prompt cache, model checks, cancellation and refusal tests for every entry point |
| Restricted projects | Separate review against [Local models only](context/local_models_only.md), including launch, restore, tools and network restrictions |

For each row, test a Mac with no Ollama installed. Unsupported actions should
explain the missing capability and offer a deliberate setup choice. Preserve
existing explicit role pins. Never auto-assign private tasks on migration.

## 6. Qualify and roll out

**Benchmark before changing the recommendation.** Use a lower-memory Mac
and a higher-memory Mac, with the oldest and newest OS builds proposed for
support. Match model family, size, context, prompt and quantization as closely
as possible and report differences. Compare to the current Ollama release.
The [existing speed test](context/local_runtimes.md#speed-test) deliberately
defeats prefix reuse and serializes runs. Add a separate repeatable benchmark.
Check the app's per-runtime request queue as well as the engine's concurrency
limit. Test one and three slots end to end, including queue time. Enable
multiple slots only where the chosen model and context fit the memory budget.

| Workload | Record |
| --- | --- |
| Clean setup, cold first turn, warm single tab | Setup failures, time to usable answer, first token, output rate and peak memory |
| Repeated long prefix, project switch, return after restart | First-token latency, cache hits, disk growth and writes, with SSD caching off and on |
| Three concurrent coding tabs with tool calls | Per-tab median and p95 first token, completed turns per minute, tool correctness, starvation, memory pressure and swap |
| Cancel, unload, sleep/wake, crash and restart | Time to recover, orphan processes, stale credentials, lost or duplicated turns |

**Proposed decision rule.** Run at least 30 paired warm trials per workload
and machine. Qualify a hardware tier when the shipping configuration improves
three-tab throughput or repeated-prefix median first-token latency by at
least 15%, with no more than a 10% single-tab median latency regression.
Require successful end-to-end setup, no observed tool or privacy regressions,
no starvation or sustained memory pressure, and passing recovery tests.
These proposed thresholds still need validation. Record the results by
tier. Keep Ollama first on tiers that miss them.

**Delivery order**

1. Land recorded fixtures, external-connection fixes and the packaging
   proof. Keep the existing experiment and defaults.
2. Ship managed setup, isolated inference, model management and explicit
   selection as an opt-in. Test on a clean Mac and an upgrade with Ollama,
   external oMLX, both present and neither present.
3. Enable the recommendation for qualified new profiles through one
   reversible backend policy. Verify fresh install → model → tool-using tab →
   restore → switch to Ollama → switch back. Verify Intel and non-Mac
   behavior. Roll back by disabling the recommendation for new setups while
   keeping existing selections and installations usable.
4. Enable each built-in task after its own tests. Track coverage in help
   until every supported task works on a clean oMLX-only installation.

For implementation changes run the repository's affected gates and backend
staleness check. Record actual Mac runs separately from fixture tests and
Linux CI. Live desktop checks are user-run. Keep the test record in
[the local agents checklist](../todo/group-s-agents.md#omlx-on-a-mac--docscontextlocal_runtimesmd-omlx).
