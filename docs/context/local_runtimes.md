# Local runtimes

Other local-model runtimes besides Ollama (llama.cpp `llama-server`, LM Studio's
`llmster`, Lemonade, any OpenAI-compatible server): plan
`docs/local_runtimes_plan.md`, build notes `docs/local_runtimes_handoff.md`.
Code: `src-tauri/src/services/local_runtime/`, `commands/local_runtime.rs`,
`src/components/models/Runtime*.tsx`.

Below: what each runtime actually answered when it was measured (Phase 0). The
adapters and their tests are built from these observations, so read the
runtime's section before changing its adapter. The raw response bodies were
recorded outside the repository; the ones the tests replay are in
`src-tauri/src/services/local_runtime/fixtures/`.

## Speed test

`services::model_speed` (commands `test_local_model_speed` admin,
`local_model_speeds` core; UI `models/ModelSpeed.tsx`, `stores/modelSpeeds.ts`).
What a reader would get wrong:

- **Engine numbers where there are any.** Ollama's `/api/generate` (non-streamed)
  answers `eval_*`, `prompt_eval_*` and `load_duration`; llama-server ends its
  stream with `timings`. Other runtimes are timed from the stream
  (`source: measured`): generation from the first text chunk to the last, and
  **no prompt rate**, since the wait before the first token holds a JIT load too.
  Reasoning chunks count as output.
- **A fresh run mark leads the prompt** so no KV cache or checkpoint holds any of it: a
  cached prefix would report thousands of prompt tokens per second.
- **No keep-alive is sent**: the server's own applies, a test pins nothing. A
  held (user-unloaded) model is not released by a test.
- **Only a listed model**: Ollama's `installed_match` (a cloud model is
  `model_not_local`), a runtime's `list_models`. One test at a time per process
  (`model_speed_busy`). `stream_options.include_usage` is dropped and the
  request sent once more when a strict server answers it with a 4xx.
- Results: `<state_dir>/model-speeds.json`, one per (runtime, model), newest
  200. The "+" menu re-reads them each time it opens (a popout has its own store).
- **A runtime on a connected machine** is tested like any other, through
  `RuntimeRecord::target` (the forward's socket, its key, the owner recheck;
  `local_runtime_tunnel_down` without a forward: a test opens none). It waits
  in a queue of its own (`queue_endpoint`): its address is that machine's
  loopback port, which here may be another server's.

## Agent tabs on a runtime (step C1)

What a later reader would get wrong (code: `local_runtime/launch.rs`,
`local_drivers.rs`):

- **The id is the only thing that travels.** `PtyOptions.local_runtime`
  (JSON `local_runtime`), the persisted `localLaunch.runtimeId`, and the
  `runtimeId` argument of `list_local_drivers` / `prepare_local_launch` /
  `prepare_local_agent`. The address is read from `settings.json` at spawn
  (`launch::prepare_spawn`, right after the Local models only gate in
  `launch_prep::prepare`) and reaches the CLI through config only: OpenCode's
  inline provider (`OPENCODE_CONFIG_CONTENT`, provider id = runtime id, built
  instead of the loaded-Ollama-models one) or vibe's home. A URL anywhere in a
  runtime tab's argv refuses it.
- **An agent gets the address the owner gate judged, never a name** (final
  review). The CLIs resolve a host themselves (`localhost` often to `::1`
  first), so a record saved as `http://localhost:P` beside a server on
  `127.0.0.1:P` would hand a fenced squatter on `[::1]:P` every prompt of the
  tab. `launch::saved_endpoint` runs `loopback_owner::pick` over the name's
  families and writes the passing literal into every config (Claude's
  `ANTHROPIC_BASE_URL`, Codex's provider, OpenCode's, vibe's); nothing
  listening: `127.0.0.1`, where this app starts a `localhost` runtime; a
  refused listener refuses the spawn (`local_runtime_listener_refused`). Off
  Linux `pick` has no answer and the record is unchanged. A spawn is judged at
  spawn time only: a listener swapped later is not seen.
- **A runtime line is never a verified local launch.** `identify_local_launch`
  and `local_launch_line_ok` stay Ollama's; only `runtime_launch_line_ok`,
  keyed by the recorded runtime id, accepts a runtime line (restore, phone).
  A Local models only project refuses any spawn with a runtime id in
  `agent_privacy::gate_with`, before `vet` and before anything is asked.
- **vibe homes are `vibe_local/<runtime id>.<model>`, one folder.** Built from
  the raw model name, a `/` written `~` and a `:` written `+` (neither is a
  model-name character, so `a:b` and `a-b` never share one, as their alias
  would): the fence mounts a `VIBE_HOME` only when it is a
  direct child of `vibe_local` (`agent_fence::local_model_home`), and a nested
  home would sit inside another model's. The config's provider is named after
  the runtime, so it is never byte-identical to `vibe_local_config` and
  `local_vibe_launch` never vouches for it: such a tab gets no root-lane token
  and no runtime address becomes a `LocalModel` endpoint (decision 5). The
  spawn rewrites the config from the record of that moment and drops the
  renderer's `VIBE_*` variables.
- **Tools and windows come from the seam, never a guess.** vibe keeps its tools
  unless the runtime says the model has none (a generic server cannot say);
  OpenCode's `limit.context` is the runtime's reported window, omitted when it
  reports none. Below 65 536 the config also carries a `compaction` block
  (`local_drivers::opencode_compaction`, Ollama's config too): OpenCode 2.5.1
  reserves a flat 16 000 tokens from a 32 000 window up and keeps 15 000
  through a compaction, so at 32 768 a tab compacted on every message.

## Claude Code and Codex on a runtime (step C2)

- **Claude Code's line is plain `claude --model <m>`**, the tab's
  `--session-id <uuid>` or a restore's `--resume <uuid>` after it, never behind
  a `--` (`runtime_session_tail_ok`). Its whole provider wiring is environment,
  set at spawn from the record (`local_drivers::claude_runtime_env`): the env
  block of `claude_managed_settings` without its `allowedProviders` pin, plus
  `ollama launch claude`'s extras (4.1), telemetry and nonessential traffic off,
  and `CLAUDE_CODE_MAX_CONTEXT_TOKENS` only when the runtime reports the loaded
  window (for a model id Claude Code does not recognize it otherwise assumes
  1M). The renderer's `ANTHROPIC_*`/`CLAUDE_CODE_*`/proxy values are dropped and
  the app's own inherited `ANTHROPIC_*` emptied. It runs in the local-model home,
  so `resolve_claude_session` finds its log there; no `--remote-control`.
- **Codex's provider block lives in the local-model home, written last.**
  `agent_home::place_codex_runtime` runs after `prepare_agent_home` (so after
  the `agent_global` merge and the hooks) and edits `[model_providers.<id>]` in
  place with `toml_edit`: exactly `name`, `base_url = <root>/v1`,
  `wire_api = "responses"`; any `rt-…` block whose runtime is no longer saved
  is dropped. The merge takes a layer's own provider out and back in once, so
  the second spawn may swap two provider blocks; from then on the file is a
  fixed point. The argv carries `-c model_provider="<id>" --model <m>`, plus
  (added after the allowlist check) `-c model_catalog_json=<home>/.codex/
  runtime-catalogs/<id>.<model>.json` (the same leaf), a top-level config key being shared by
  every Codex tab of the home. Codex stays unkeyed: its local-model sessions
  are not in the scope home the resolver searches.

## Native adapters (step B)

What a reader of the measurements below would not expect from the code
(`local_runtime/{llama_server,lmstudio,lemonade,native}.rs`, tests in
`native_tests.rs` replaying `fixtures/`):

- **Nothing of a listing is passed on.** Each adapter copies named fields into
  its own entry type; `status.args`, `model_path`, `checkpoint(s)`,
  `launch_command` never leave it (a test serializes the answers and looks for
  the recorded `<scratch>` paths). An error names the HTTP status and, when it
  is a plain token, the server's error type (`model_not_found`), never its text.
- **The endpoint probe reads the body** (`openai_compat::judge_answer`): 400/422
  = route exists; 404/405/501 = absent; any body saying "Unexpected endpoint"
  = absent whatever the status (LM Studio); a 2xx only counts as present for a
  JSON object without `error`; everything else is `unknown`, which no driver
  treats as available. `OPTIONS` is never used.
- **Context windows reported are what a chat gets.** `Capabilities.context_length` is
  the loaded window (llama-server `meta.n_ctx`, LM Studio
  `loaded_instances[].config.context_length`, Lemonade the health's
  `recipe_options.ctx_size`) and absent for an unloaded model: LM Studio would
  JIT-load it at 8192, and the trained maximum is not a window. `RuntimeModel.
  context_length` (the row chip) is the loaded window, else the trained maximum.
- **llama-server abilities need the model loaded** (`Unsupported(model_not_loaded)`
  otherwise); load/unload need router mode (`/props` `role: "router"`), else
  `Unsupported(not_router)`. Load and unload answer before the state changes, so
  they poll the listing (180 s / 15 s) and answer `local_runtime_not_settled`
  when it did not arrive. The router's own `-c` decides the window: there is no
  per-load context to send.
- **Load context** for LM Studio and Lemonade: `min(32768, trained maximum)`
  (`load_context`; the smaller window a spawned Ollama gets). LM Studio also
  sends `parallel` (next section); Lemonade sends `ctx_size` only for a `llamacpp` model.
- **Lemonade lists only downloaded `chat` models** (an unlabelled entry stays);
  its `unload` refuses an empty name before any request and only sends a model
  the health says is loaded. LM Studio's unload takes the `instance_id`s from the
  listing, never from the caller. Locality: LM Studio never, Lemonade only for a
  downloaded model from a local `source` with every required checkpoint present
  and no `cloud_provider`, llama-server only for `source` `models_dir`/`cache`
  with `/props` identified.

## oMLX (macOS)

`local_runtime/omlx.rs`, tests in `native_tests.rs` `omlx_tests`. **Read from oMLX's
source at 0.8.6rc1 (2026-12-12), not measured**: no Mac was at hand, so the test bodies
are synthetic. Measure it on a Mac before building more on it. What a reader would get
wrong:

- **Saved addresses are connect-only, offered on a Mac only** (`OFFERED_KINDS`; a saved one is shown
  anywhere). It ships as a signed app (a 400 MB `.dmg`) or a Homebrew formula, neither
  of which the install fence was shown to confine: `no_install`, `no_start`.
- **Two listings are joined.** `/v1/models/status` has the details and the real ids,
  but also hidden models, drafters and GGUF files nothing can serve; `/v1/models` has
  what is offered, under aliases, which load and unload do not take.
- **It is the one runtime on this computer with a saved key**
  (`RuntimeRecord::saves_key`, loopback only; keychain, `runtime_key.rs`): its app's
  setup demands one, so without it nothing answers. `RuntimeRecord::local_key` is the
  one place that picks between that and a started server's key (gap 163); the app's
  requests and the agent tabs both take it from there.
- **The key goes out only after a greeting** (`Omlx::greet`, and `vet_for_tab` before an
  agent tab gets it): off Linux nothing judges who listens on a port, 8000 is a common
  one, and this key outlives a run. A keyless `GET /health` must answer in oMLX's shape.
  A program that *poses* as oMLX, or takes the port after a tab started, still gets it
  (threat model 174).
- **A settings patch cannot change `local_runtimes`** (`commands/settings.rs`), or it
  could re-aim a runtime that has a key; only the runtime commands can.
- **The admin API is never asked**, so there is no download or delete here. It takes
  only the main key and also changes the server's settings; agent tabs hold the saved
  key, so the UI asks for a *sub key*, which that API refuses.
- **Locality is not attested.** A Prefill Accelerator (another Mac or a CUDA machine)
  may compute part of a prompt, and no `/v1` answer says so.

### Managed oMLX

The [step 2](../omlx_macos_plan.md#2-add-a-managed-installation-alongside-external-connections)
card lives under the Other local runtimes experiment. The app treats every saved
oMLX address as external. The dedicated backend operation takes no saved
record, path, key or URL. It selects a pinned 0.8.8 disk image by native
Apple Silicon support and macOS major version (15 or 26–27).

The installer holds oMLX's update lock and a lease on the state folder
(`process_lease`, `managed-omlx`). The lease also covers the running server, so a
second app process gets `local_runtime_busy` for an install, a start, or a model
download or deletion. It is counted per process and goes with its last holder. The installer first asks for room for the image and the
unpacked copy at once (the card's number is `INSTALL_SPACE` in
`commands/local_runtime/managed.rs`, held to the pins by a test). It
downloads into the install fence's scratch space, checks the digest before
mounting read-only there, copies the app into a fresh staging directory and
checks Gatekeeper's assessment and the code signature against the publisher's own
requirement (`SIGNER`: bundle id `app.omlx`, team `PSK5Q5T46L`). The download, copy
and checks each have a time limit and end on Cancel; only attaching and detaching
the image is left to finish. The bundled interpreter
must resolve inside the copy. A second, read-only probe fence runs the
bundled CLI's version command with a separate home and isolated imports.
An unavailable fence or rejected mount ends the attempt. There is no global
install, Homebrew step or menu-bar launch.

Before activation, `install/omlx/trial.rs` passes a prebound loopback socket
to the headless CLI. It checks the child PID, health, authenticated version
and model list. A failed trial or cancellation drops the candidate. The
installer syncs a complete generation, replaces `.omlx-active` atomically and
then removes the one it replaced (almost 2 GB) and staging a killed app left. A start repeats the signature and health
checks. Only the pinned version starts. Stop and app shutdown target the
owned process group. Each run has a private temporary home and a fresh key, and
the bootstrap ends the server when the app is gone without its exit teardown
(a crash); the next start removes the home that left.

`managed_omlx.rs` keeps a separate identity in
`<state>/local-runtimes/managed-omlx/instance-id`. The two desktop commands
in `commands/local_runtime.rs` expose status and fixed actions. One job runs
at a time across windows. Cancellation names its token. External addresses,
keys and agent routes stay separate.

- **One damaged part does not hide the card.** A model whose files do not match is
  `damaged` (Delete instead of Download); an unreadable activation record reads as not
  installed, since an install replaces it. A lost or unreadable identity file is written
  again by the next install, with the id of the one instance folder that is there; a
  link in its place is refused.
- **Quitting waits up to 5 s for the job in flight**: its installer shell and staging
  folder are the job's, not the server's. The window gets reason codes only, the detail goes to
  the app's log.
- **The experiment switch only hides the card.** A running server goes on until Stop or
  quit. Nothing removes the installed program yet.

`omlx_models.rs` pins the [Qwen3 test model](https://huggingface.co/mlx-community/Qwen3-0.6B-4bit/tree/73e3e38d981303bc594367cd910ea6eb48349da8).
The downloader writes in a disposable install fence, verifies filenames,
sizes and digests, then renames the complete directory into the instance
store. Stop first to change the store. Start hashes the files, hands the server
each whole catalog model's own folder read-only (never the store itself) and
requires the reported model IDs to match. The server's outbound network is not
denied yet (step 3). Confirmed
deletion takes a catalog model's own folder in whatever state it is. Tool use, practical context and
memory headroom have not been qualified. There is no model recommendation
or agent routing for the managed instance.

**Opt-in Mac check.** In the `mac-installs` workflow choose arm64, set
`clis` to `none`, enable `omlx` and turn off `ollama` and `dmg` to isolate
the lifecycle test. The arm64 job exercises macOS 26. For a separate macOS 15
or 27 check, the same test runs from the repo root on Apple Silicon.

```sh
LIVE_OMLX_INSTALL=1 cargo test -p tabtivity --no-default-features --lib -- \
  --ignored --exact --nocapture services::local_runtime::install::omlx::tests::stage_omlx_on_mac
```

Look for one passed test. It downloads the package and test model into
disposable state, verifies activation and discovery, stops the server,
deletes the model and checks cleanup. There is no live Mac result yet.
Linux tests simulate the package tools and exercise rollback and process cleanup.

## Parallel requests

`local_runtime/parallel.rs`, `LocalRuntimeSetting.parallel` (unset = 1, at most
8), command `set_local_runtime_parallel`, UI `RuntimeParallelRow.tsx`.

- **The context grows with the slots.** Both engines take one context for all of
  them. llama-server without a unified cache (any explicit `-np`) gives each slot
  `-c / -np` (b12952 source, `llama-context.cpp`, `server.cpp`), so a start
  passes `-c 32768·N -np N`. LM Studio's docs say its slots share one unified
  cache; a load sends `context_length: window·n, parallel: n`, with `n` cut until
  the product fits the model's `max_context_length`.
- **An agent is told one request's window.** llama-server's `meta.n_ctx` and
  `/props` are already one slot's (`slot_n_ctx`). LM Studio lists the whole
  context, so `parallel::share` divides it, only for a runtime set above 1 and
  never below `min(context, 32768)` (a model the user loaded there has 4 slots
  by default and would otherwise be reported at 8192).
- **Not live-measured:** LM Studio with `parallel` above 1 at these sizes, and
  a llama-server start with `-np` above 1 (read from the source only).
- A llama.cpp server this app cannot start shows no row: `-np` is a start flag.

## Install, start and download (step D)

What a reader would get wrong (`local_runtime/{process,install,version}.rs`, the pull/delete
methods of the three adapters, `http_local::open_lines`):

- **Installs are fenced and backend-run** (install-fence rule, AGENTS.md Invariants,
  `docs/install_fence_plan.md`). `install_local_runtime(id)` builds a `sh -c` script from
  fixed constants and runs it through `install_fence::wrap` (bubblewrap / `sandbox-exec`,
  the install root the one writable tree and the run's `HOME`), streaming
  `local-runtime-install-progress`. No install tab, no copy-it-yourself line, no
  terminal fallback: where the fence cannot start (no usable bubblewrap or
  `sandbox-exec`) there is no offer (`fence_unavailable`), never an unfenced install.
  The runtimes have an install root of their own (user, 2026-12-04):
  `<state>/local-runtimes/install` (`install::install_root_of`), **not** the agents'
  `<state>/agents/install`. `install::fence_run` builds the run with
  `install_fence::InstallRun::at(root, ..)`, so the runtime root is the one writable
  bind and `HOME` (`command_env` follows `run.root`); the agents' root and logins stay
  under the state mask. An agent-CLI install fence (`InstallRun::new`) writes only the
  agents' root, and agent fences restore only that one (read-only): the runtime root is
  never visible to them. The reason: a runtime binary runs on the host unfenced, so
  no agent-CLI installer (an npm `postinstall`) may be able to replace it. Tests:
  `install/tests.rs` (`the_runtime_install_root_is_its_own…`, `the_version_probe_reads…`),
  `agent_fence/tests.rs` (`the_runtime_install_root_stays_hidden_in_an_agent_fence`).
- **What is installed** (`install.rs`): llama.cpp (Linux x86-64) the pinned `b12952`
  Vulkan archive into `<root>/llama.cpp/<tag>`; Lemonade (Linux x86-64) the
  pinned `2026.49.0` rootless embeddable archive into `<root>/lemonade/<version>`
  (the plan said the deb/PPA in a visible `sudo` tab outside the fence; Phase 0 found
  this archive, which needs no root and so can be fenced like llama.cpp); LM Studio
  (Linux, macOS) upstream's `install.sh --no-modify-path` with `HOME` the runtime root,
  so `llmster` lands in `<root>/.lmstudio` (Phase 0: the installer honours `HOME`), not
  the user's. Archives: download into the run's `TMPDIR`, `sha256sum -c`, unpack into
  `<dir>.partial`, check the program is there, `mv` into place (a `.partial` folder
  left by a failed run is never started). `brew` / `winget` and
  every other platform: no offer (`install_unmeasured`).
- **Updates** (`install::update_offer` / `update`, commands `local_runtime_update_offer(id)`
  core and `update_local_runtime(id)` admin). Before this, a raised pin never reached an
  existing install: the install offer is read only while the program is missing, and
  `find_binary` kept starting the old version folder. The offer reads folder names only
  (no request, no process; the one spawn is the cached bubblewrap probe the install offer
  makes too): `installed` is the version folder of the copy `find_binary` would start,
  `target` the pin; the same folder is `up_to_date`, no app copy `not_installed`, then
  the install offer's reasons. LM Studio has no pin: `known {installed: null, target:
  null}` whenever the app has a copy, and its update is the vendor script run again. An
  archive update is `install::update_plan_for`: the install script unchanged, then
  `prune_script` appended to the same `set -e` fenced script, so the kind's other entries
  (older versions, `.partial` leftovers, links as links) go only after the pinned folder
  is in place; a failed download or hash leaves the old version startable, and a failed
  removal is said, not fatal. Refused `stop_first` while this run owns a process of the
  kind under **any** id (`process::owns_kind`; `Owned::Process` carries its kind), and
  `process::KindUpdate` / `KindStart` keep a start of the kind from running beside an
  update (each side answers `local_runtime_busy`), so the owned check sees every start
  that ran. `find_binary` still prefers the pinned folder.
- **Start finds only what this app installed.** `process::find_binary` looks under the
  runtime install root and nowhere else (nothing under the agents' root counts), by absolute path (the pinned folder, else the newest
  other version folder; `.lmstudio/bin`, `.cache/lm-studio/bin` under the root for LM
  Studio), and resolves links: a link toward a copy outside the root is not ours. No
  search-path lookup, no `~/.lmstudio`. A runtime the user installed is **connect-only**:
  answered `not_installed` ("no copy installed by this app"), with the install offered;
  `already_running` when something answers at the address; never stopped.
- **Nothing of it is on a path.** The runtime dirs are not in `agent_install::bin_dirs_for`,
  so not on `paths::agent_launch_path`, and never on `effective_path`: agents reach a
  runtime over HTTP only, never as a program (tests in `install/tests.rs` and
  `process/tests.rs`).
- **The started process runs on the host, unfenced** (it owns a loopback port and the
  GPU). `spawn_reaped`, the owned list, trusted pids and `shutdown_all` are as before.
  Only a runtime install fence writes what it starts (the separate root above). A
  later runtime install can still rewrite another runtime's binary (LM Studio's
  vendor script runs with the whole runtime root writable): the runtimes trust each
  other's installers, not the agents'.
- **Version probes** (`version.rs`, `local_runtime_installed_version`): `llama-server
  --version`, `lemond --version`, `lms version`, by absolute path, through
  `install_fence::wrap_probe` (`version::probe_run`: the runtime root read-only, the
  agents' root not shown) with a probe home of their own (`<state>/local-runtimes/.probe`;
  not the agents' probe home, which holds their logins); no fence means
  `fence_unavailable`, never a bare spawn. The HTTP identity probe is separate. The
  `lms daemon status` read before a start, and `lms server stop`, are part of the host
  start/stop, not probes.
- **Owned means "this run started it".** `process.rs` keeps a per-id list beside
  Ollama's `OWNED_SERVER`; `stop` and the `RunEvent::Exit` arm
  (`process::shutdown_all`) reach only what is in it. A process kind (llama-server,
  Lemonade) is `spawn_reaped` from the backend (never from a shell tab: a fence's pid
  namespace makes the owner gate call the listener `Fenced`), recorded before the wait for
  it to answer, and stopped with its subtree (`GracefulBlocking`). Its pid is the
  `trusted_pids` of `RuntimeRecord::target`; LM Studio has none.
- **LM Studio daemonizes.** `lms daemon up` and `lms server start` return and leave
  `llmster` running, so "owned" is a memory: the app brought the server up (and the
  daemon only if `lms daemon status` said "not running" first; unknown wording counts as
  already up, never taken down). Every `lms` run has `HOME` = the runtime root. Stop =
  `lms server stop` (+ `lms daemon down` for a daemon it brought up). A failed stop
  keeps the entry, so the exit teardown tries again; at exit the daemon goes down even
  when `server stop` failed. The entry is recorded **before** `daemon up` / `server
  start` (a minute each at most), so a quit while they run still finds it, and
  `prune_stale` leaves an id with a `Busy` claim alone (its port is not open yet).
- **A quit while a start runs.** `shutdown_all` sets a flag first: a start after it is
  refused, and a start in flight that brought something up after the teardown took the
  list undoes it once its step returns. The exit does not wait for it, so a step still
  running when the process ends can leave its program behind (not measured).
- **Start argv** (built in `process::plan`, ports from the saved record, never a
  default): llama-server `--models-dir <state>/local-runtimes/<id>/models --host
  127.0.0.1 --port <p> -c 32768 -np 1` (router mode; more with Parallel requests; without `-c` a model loads at its
  trained window); Lemonade `lemond --port <p> --host 127.0.0.1 --no-broadcast
  <state>/local-runtimes/<id>/cache <…>/config` (it also opens a WebSocket port, 9000
  here, and a `llama-server` child port per loaded model on 127.0.0.1, neither of them the
  dialled one, so the owner gate never sees them); LM Studio `lms server start --port <p>
  --bind 127.0.0.1`. Only `127.0.0.1`, `localhost` or `::1` without a path prefix is started
  (`not_local_address` otherwise). The program gets `LD_LIBRARY_PATH` beside itself
  (Linux): the release archives are self-contained.
- **A started server answers only the app** (gap 163; before it, any fenced agent or any
  web page in a browser could make a started server download into `~/.cache`, load or
  delete models, and on Lemonade install a backend or register a cloud provider).
  `process::plan` takes a fresh `StartKeys` per start (32 OS-random bytes, hex; never
  written anywhere; `Debug` hides it) and passes it **in the environment only** (the
  argv is in every account's `ps`):
  - llama-server: `LLAMA_API_KEY` (b12952's `--help`: `--api-key`, env `LLAMA_API_KEY`;
    `--api-key-file` also exists). **It covers the router's `/models` routes:** b12952's
    `server-http.cpp` exempts only `/health`, `/v1/health` and the web UI's static paths,
    by path and any method; `OPTIONS` is answered before the check (no key, no data).
    The key goes in the environment and not on the argv for a second reason: the router
    strips `--api-key` from the child it starts per model (`unset_reserved_args`) but
    hands the child its whole environment, so each child on its own loopback port demands
    the key too; the router forwards the caller's headers (`Authorization` included). Its
    two own calls to a child (`/v1/streams/lookup`, `DELETE /v1/stream`, conversation
    streams of its web UI) carry no key and so now fail; the app uses neither (not
    measured). `LLAMA_ARG_CORS_ORIGINS=localhost` = same-origin only (an env var, so an
    older build ignores it rather than refusing to start). `LLAMA_CACHE` and
    `HF_HUB_CACHE` = `<state>/local-runtimes/<id>/cache`: a router download lands there,
    not in `~/.cache` (b12952 stores the Hub cache layout under `LLAMA_CACHE`, Phase 0;
    both are set so the order between them does not matter). Models a build before this
    downloaded into `~/.cache/llama.cpp` no longer list.
  - Lemonade: `LEMONADE_API_KEY` (guards `/api`, `/v0`, `/v1` and the WebSocket) and a
    second, different `LEMONADE_ADMIN_API_KEY` that nobody is given. **Admin with no
    admin key** (Lemonade's configuration guide, "admin API key"): it then defaults to
    the API key, and with neither set nothing needs authorization — so before this,
    anyone could send `llamacpp_args` overrides; with only the API key, whoever holds it
    (a runtime tab) could. The separate admin key keeps backend argument overrides
    (`/v1/load`, `/v1/pull`, `/v1/models/register` `*_args`/`merge_args`) and
    `/internal/*` out of everyone's reach; the app sends none. Lemonade's CORS admits
    loopback origins on its own (`allowed_origins` adds others); a page still lacks the
    key. Its cache and config folders are the positionals above (a Lemonade the user runs
    keeps `~/.cache/lemonade` and `~/.config/lemonade`), its Hub downloads
    `HF_HUB_CACHE=<…>/huggingface`. Lemonade's own `llama-server` child is its business:
    it gets no key from us (not measured whether Lemonade gives it one).
  - LM Studio: **no key**. `lms server start` has no flag or variable for one (LM
    Studio's API tokens are made in its app's Server Settings); CORS is off unless
    `--cors` is passed, and it is not. Same in kind as Ollama's open API.
  The key is the owned entry's (`Owned::Process.key`, gone with the entry);
  `process::runtime_key(id)` feeds `RuntimeRecord::target`, and `http_local` sends
  `Authorization: Bearer <key>` on every request of every adapter, the speed test and
  the start's own readiness probe (built after the entry is recorded). A runtime tab
  gets it at spawn (`launch::prepare_spawn_via`) exactly as a tab on a runtime on a
  connected machine gets its relay token: under a carrier `agent_exec` maps just before
  the CLI runs (Claude Code's `ANTHROPIC_AUTH_TOKEN`; the others'
  `api_proxy::RUNTIME_TOKEN_ENV`, which vibe's `api_key_env_var`, Codex's `env_key` and
  OpenCode's `{env:…}` name). The carriers are in `tmux_local::SECRET_ENV`, so the key
  rides no tmux argv (a plain variable or OpenCode's inline config would: both go out
  as `new-session -e`), and it never enters a file. On Windows (no tmux, no carrier
  step) it goes in under the variable itself. A runtime the user started, or one not started in this run,
  keeps the placeholder. Limits: the key changes per start, so a tab that outlives a
  restart of its runtime gets 401 until it is restarted; a runtime tab's agent holds
  the key and so can reach the server's own model routes (download, delete), as it
  always could reach the model. Nothing of this was run live.
- **Downloads.** The renderer sends a name; the backend checks its shape per kind
  (`user/repo[:quant]` for llama.cpp and LM Studio, a plain catalog name for
  Lemonade) and writes the request. llama-server: the event stream
  `GET /models/sse` is opened **before** `POST /models` so no event is missed;
  progress sums `{url:{done,total}}` over the repo's files; `download_finished`
  (documented, never captured: the recording was cut at 6 KB) or the status
  leaving `downloading` ends it, `download_failed` fails it, a stream silent for
  180 s, or followed for 6 h in all (`Settle::total`: a stream that keeps sending other
  models' events never goes idle), is `local_runtime_not_settled` (read the list). LM Studio: `POST
  /api/v1/models/download` with a Hub URL the backend builds, then the job polled
  once a second (job id only as a plain token). Lemonade: `POST /v1/pull` with
  `stream:true, subscribe:false` (a bare `stream:true` holds the request open),
  then `GET /v1/downloads` until the job is `complete`. Polls are bounded
  (six hours) and one download runs per runtime. There is no cancel: none of the
  three cancel routes was measured, so a download the app stops following
  continues in the runtime.
- **Deletes.** llama-server: `DELETE /models?model=<id>` (query string), only for a
  listed `can_remove` model; a `--models-dir` file is `not_removable` and nothing
  is sent. Lemonade: `POST /v1/delete`, only for `source` `huggingface` or
  `modelscope` (never a file the user pointed it at). LM Studio has none. The
  listing carries the answer (`ModelList.removable`).

## Runtimes on a connected machine (rules)

`local_runtime::{host_bound, tunnel, remote_owner}`; plan
`docs/remote_runtime_chat_plan.md`.

- **States** (`HostState`): `unsupported_os` (Windows); `host_disconnected` (no
  live pooled connection to the machine, or the forward's master is dead);
  `tunnel_down` (connected, no forward); `listener_refused` (another account
  holds the port: `HostInfo.note` names it), `owner_unknown`, `not_answering`
  (nobody listens, or the last listing failed); `needs_key` (the last listing
  answered 401); `ok`. Status reads the registry row, the socket file and
  `ssh -O check`, and spawns nothing else.
- **Who may open a tunnel**: Add, Find models, Connect tunnel / Probe
  (`runtime:<id>` owns it) and a tab start with `PtyOptions.user_started` in
  the desktop window (its PTY id owns it). Never launch, a restored tab, a
  menu opening, a poll, the phone, `probe_local_runtime` or
  `list_runtime_models`. Opening never dials or prompts: it needs the pool's
  live connection to the record's own machine.
- **Owner check first**: every open runs `remote_owner` on the record's port
  (its named uid accepted). Nobody listening opens nothing; a refusal also
  cancels the runtime's existing forward. "Find models" checks port 8000 only,
  before any HTTP, and saves a record only for an accepted owner.
- **The app's own requests** (a listing, a probe, a tab start's reading of the
  model) carry the key, so `RuntimeRecord::target` goes through
  `tunnel::checked_target`: the owner check runs again when the last accepted
  one is older than 60 s, and anything but the accepted owner at the forward's
  own end closes the forward before anything is dialled. Status never runs it.
- **What reopens**: only a runtime whose tunnel was opened in this app session
  and still has an owner, when a pooled connection to its machine comes up
  (`tunnel::reopen_after_connect`, spawned from `remote::hold_connection`),
  the owner check first. Disconnect, removal and the last owner's end (tab
  teardown, `port_forward::close_for_tab`) take it off that list; it starts
  empty at launch.
- **Last listing**: `<state_dir>/runtime-listings.json`, bounded (128 models,
  valid ids, 32 runtimes), written after a successful listing, removed with
  the record. The + menu reads it; nothing is dialled to show it.
- Removing the last runtime naming a Machines entry ends that machine's
  connection (a machine connection exists only to carry these tunnels).

## Agent tabs on the machine's model server (rules)

`local_runtime::host_spawn`; plan `docs/remote_runtime_chat_plan_part2.md`.
A remote project's agent tab may run on its host against a runtime saved on
that same machine (`PtyOptions.host_runtime = { runtime_id, driver, model }`,
the tab record's `hostModel`). It uses no tunnel.

- **Ids only**: the line comes from the driver table (`opencode`, `claude`,
  `codex`; vibe and every other CLI refuse), the address from the saved record
  and the owner check. The renderer's `cmd`/`args` never run (only a validated
  session tail survives) and its wiring variables are dropped.
- **Same machine** by target key between the tab's host and the record's
  `host`; a mismatch is `local_runtime_not_here` naming both machines. Never
  here, in a container, in a VM project, on Windows (`unsupported_os`), on a
  server.
- **Owner check at every spawn**, restore and reattach, over the live master,
  after the tab's connection was made; a refusal starts nothing.
- **On the host**: its own home `<agent dir>/<slug>-agent-home-local` (else
  below `~/.local/share/<slug>`), the CLI's config set inside the `-lc` script,
  Codex's provider as `-c` overrides (its `config.toml` and folder trust kept).
  The key rides `SendEnv` as `LC_<APP>_RT_KEY` (tmux slot 8701 on tmux 3.0+),
  never an argv or a file; a keyed runtime whose key did not arrive stops with
  `local_runtime_key_not_delivered`. A locked keyring starts the tab keyless.
  The key's intake (`remote_agents::host_wiring_parts`) is the first thing in
  the `-lc` script, before the home swap and the CLI's installer: the carrier
  is exported in that shell, and nothing but the CLI may inherit the key. tmux
  copies the slot's variable into the session at every attach, so the client
  clears it after `new-session` (`set-environment -t <session> -u`); the
  script's own clear only runs when the session is made.
- **Never in a Local models only project**: `agent_privacy::gate_with` refuses
  a spawn with `host_runtime` before `vet`, whatever `cmd` it names (the host
  step builds the agent's line after the gate, so the gate cannot go by
  `is_agent` alone).
- No cloud token, no MCP lane, no model default, no `--remote-control`, never a
  local-model identity. Not movable to another place; never started headless.
- Readers use the `-local` home: noted per launch id at spawn, or by the
  readers' `hostModel` argument.

# Phase 0 measurements

Run: 2026-12-03. Plan: `docs/local_runtimes_plan.md`, Steps -> Phase 0. No application code was written. Everything here was observed on one machine unless it says "from docs, not observed" or "not measured". `<scratch>` stands for the scratch folder `tmp/local-runtimes-phase0/`, `<home>` for the user's home.

Status of this file: complete. Open items are only section 7 (needs the user's host) and the Claude Code runs the table marks PARTIAL / NOT COMPLETED (a 4B model's edit quality, not the wire).

## 1. Environment and limits of this run

- Host: Linux 7.0 (Ubuntu 26.04), 24 hardware threads (12 cores), 122 GB RAM, inside the agent fence (bubblewrap). **No `/dev/dri`: no GPU, no Vulkan device.** `llama-server --list-devices` printed `Available devices: (none)`; `lms runtime survey` printed `No GPUs detected`. Everything ran on the CPU.
- **The host was heavily loaded by other jobs** (load average 40-75 on 24 threads, Rust builds). CPU numbers are noisy: the same 4B model decoded 16-20 tok/s on a quiet minute and 0.6 tok/s under load with 12 threads, 3.2 tok/s with 6 threads. No tok/s figure in this file is a benchmark.
- Because of that, agent runs use a small prompt and generous time-boxes (25-40 min). Wall-clock seconds in section 3 are only a sanity check.
- Network worked. No root. Everything installed under `<scratch>`; LM Studio's installer wrote under a scratch `HOME`.
- Versions:

| Thing | Version |
|---|---|
| llama.cpp `llama-server` | `1.1.0-dev (build 12952, commit 445d5f041)`, release asset `llama-b12952-bin-ubuntu-vulkan-x64.tar.gz` (Vulkan build, ran CPU-only) |
| LM Studio headless | `llmster v0.1.2+1` (installer `0.1.2-1`, full variant), `lms` CLI commit `138dcff`, engine `llama.cpp-linux-x86_64-avx2@2.83.0` |
| Lemonade | `lemond version 2026.49.0`, `lemonade-embeddable-2026.49.0-ubuntu-x64.tar.gz`; its own CPU llama.cpp backend build `b12633` |
| Ollama (the user's server, read-only use, plus the `ollama` CLI) | `0.40.19` |
| Claude Code | `2.1.335` |
| Codex | `codex-cli 0.173.0` |
| OpenCode | `v2.4.4` |
| vibe | `3.2.0` |

- The agent CLIs were the user's installed binaries (resolved past the Tabtivity shim), each run under `env -i` with a scratch `HOME` (so none of the tab-identity or MCP variables, no login and no config of the user's were visible), the project folder in a scratch folder **outside** the repository tree (inside it, Claude Code and vibe walk up and load the repo's `CLAUDE.md`/`AGENTS.md`).
- No cloud turn was made. Every agent run pointed at a loopback runtime URL. Claude Code's stub tests used `stub_anthropic.py` from `scripts/verify-cli/` (no model).
- **The model.** One GGUF for every runtime: `Qwen3-4B-Instruct-2507-Q4_K_M.gguf` (unsloth), from `https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf`. Size 2,497,281,120 bytes. sha256 `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597` (matches the Hub's LFS oid). Why not `qwen3-coder`: the only `qwen3-coder` GGUFs are the 30B-A3B (18.6 GB), too big and too slow for a 4-8 B CPU check; the nearest small Qwen with native tool calling was the 4B Instruct-2507. It reports tool use in all three runtimes. It is a **weak** agent model (see the Claude Code rows).
- Not measured (needs the user's host): 890M placement, Vulkan-vs-ROCm tok/s. See section 7.

## 2. Runtimes

All requests went to `127.0.0.1` on a free high port. "Empty POST" is a POST with no body and no content type; "`{}` POST" is a POST of `{}` as JSON. Fixture names are in `fixtures/<runtime>/` (each folder has a `README.md` naming request, status and version per file).

### 2.1 llama.cpp `llama-server` (router mode)

- **Install:** `curl -sL -o llamacpp-vulkan.tgz https://github.com/ggml-org/llama.cpp/releases/download/b12952/llama-b12952-bin-ubuntu-vulkan-x64.tar.gz`, then `tar xzf`. The folder is self-contained (run with `LD_LIBRARY_PATH=.`). GitHub's `releases/latest` is now `v1.1.0` and carries only `nightly-tag.txt`; the binaries are on the nightly pre-release tags `bNNNNN`. `b12952` was the newest tag with a full asset list that day (`b12957` had 14 assets and no Linux CPU/Vulkan archive yet).
- **Build used:** Vulkan x64. It starts with no GPU: `llama-server --list-devices` prints `Available devices: (none)` and inference runs on the CPU backends.
- **Version:** `llama-server --version` -> `version: 1.1.0-dev (build 12952, commit 445d5f041)`. `GET /props` has `"build_info":"b12952-445d5f041"`.
- **Default port:** `--port` default is **9931** per `--help` (env `LLAMA_ARG_PORT`); default host `127.0.0.1`. Do not hardcode it.
- **Router mode:** started with `--models-dir <dir>` and no `-m`. Log: `starting server in router mode. models will be automatically loaded on-demand`. A model is a `*.gguf` file in the dir (a symlink works). The router spawns **one child `llama-server` per loaded model on a random loopback port** (seen: 54595, 40921, 37903). Global flags typed after `--models-dir` (`-c 65536 -np 1 -t 6 -tb 6 --metrics`) reach every child (seen in the child's `status.args` and `meta.n_ctx`).
- **Context trap:** with no `-c`, the child loads the trained context (262144) with 4 slots; resident size was 42 GB for a 2.5 GB file. The app must pass `-c`/`-np`.
- **Security notes it prints:** `no API key is set and CORS allows all origins`; `router mode enabled - do not expose to untrusted environments`. `--api-key` exists.
- **Identity proof:** `GET /props` -> `{"role":"router", ..., "build_info":"b12952-445d5f041", ...}` (`props_router.json`); header `Server: llama.cpp`; `system_fingerprint` of a completion = the build id. With `?model=<id>` `/props` is proxied to the loaded child and carries `model_alias`, `model_path`, `chat_template`, `chat_template_caps` (`props_model.json`).
- **Listing / capability fields** (`GET /models` and `GET /v1/models` return the identical body: `models_unloaded.json`, `models_loaded.json`): per model `id`, `aliases`, `tags`, `object`, `owned_by:"llamacpp"`, `created`, `status{value,args,preset}`, `architecture{input_modalities,output_modalities}`, `source` (`models_dir` or `cache`), `can_remove`, `context_length` (trained maximum) and, only while loaded, `meta{vocab_type,n_vocab,n_ctx,n_ctx_train,n_embd,n_params,size,ftype}`. **No tool-use flag in the listing.** Tool support is in the child's `/props?model=<id>` as `chat_template_caps.supports_tools` / `supports_tool_calls` (true here); reasoning as `supports_reasoning_effort` (false here); vision as `modalities.vision` and `architecture.input_modalities` (a pulled `ggml-org/tinygemma3-GGUF` showed `["text","image"]`).
- **Residency:** yes, `status.value`: `unloaded`, `loading`, `loaded` (all observed); `sleeping`, `incomplete`, `failed:true`+`exit_code` are from docs, not observed; `downloading` was seen on the SSE stream. `POST /models/unload` is asynchronous: the next `GET /models` still said `loaded`, a second later `unloaded`. CPU/GPU placement is **not reported** (and not measurable here).
- **Load / unload / pull / delete:**
  - `POST /models/load` `{"model":"<id>"}` -> `200 {"success":true}`; returns before the model is ready (poll `status.value`). Unknown id -> `404 {"error":{"message":"File Not Found","type":"not_found_error","code":404}}`.
  - `POST /models/unload` `{"model":"<id>"}` -> `200 {"success":true}`.
  - A chat request naming an unloaded model loads it (default `--models-autoload`); an unknown name -> `400 model 'nope' not found`.
  - **Pull:** `POST /models` `{"model":"<user>/<repo>[:quant]"}` -> `200 {"success":true}`, a background download; progress on `GET /models/sse` (`model_status`, `download_progress` with `{url:{done,total}}`, `download_finished`/`download_failed`, `model_remove`, `models_reload`; excerpt `models_sse_pull.txt`). Invalid repo -> `400 error: invalid HF repo format, expected <user>/<model>[:quant]`. Goes to `$LLAMA_CACHE` (default `~/.cache/llama.cpp`; I set it to scratch). The pulled model then lists `source:"cache"`, `can_remove:true` (`models_with_cache_entry.json`).
  - **Delete:** `DELETE /models?model=<id>` (model **in the query string**; a JSON body gives `400 model must be a non-empty string`) -> `200 {"success":true}` for a cache model; `500 ... is not removable (not from cache)` for a `--models-dir` model; `500 ... is not found`. `DELETE /models/<id>` -> `404`.
- **Local-weights marker (decision 5):** `source` = `models_dir` (a file on this machine) or `cache`; `status.args` has `--model <path>` or `--hf-repo`. There is no cloud kind. **The listing leaks absolute paths** (`status.args`, `status.preset`, and `model_path` in props), so an adapter must not forward them to a browser.
- **Metrics / slots:** `GET /metrics?model=<id>` (needs `--metrics`, else `400`) is Prometheus text (`llamacpp:prompt_tokens_total`, `tokens_predicted_total`, ...). `GET /slots?model=<id>` gives per-slot `n_ctx`, `is_processing`. `GET /health` -> `{"status":"ok"}`.

Routes (model loaded):

| Route | Valid body | Empty POST | `{}` POST | `OPTIONS` | Note |
|---|---|---|---|---|---|
| `POST /v1/chat/completions` | 200 | 400 | 400 `model name is missing from the request` | 200 | has `timings` |
| `POST /v1/responses` | 200 | 400 | 400 | 200 | Codex tool types `namespace` and `web_search` skipped with a log warning |
| `POST /v1/messages` | 200 | 400 | 400 | 200 | Anthropic shape, also has `timings` |
| `POST /v1/messages/count_tokens` | 200 `{"input_tokens":14}` | 400 | 400 | 200 | works |
| `POST /infill` | 200 | 400 | 400 | 200 | FIM prompt with Qwen `<\|fim_prefix\|>` tokens |
| `POST /completion`, `/v1/completions`, `/v1/embeddings` | not exercised | 400 | 400 | 200 | |
| `GET /api/tags`, `/api/show`, `/api/version`, `/version`, `/api/chat`, `/v1/models/<id>` | 404 | | | | no Ollama API |
| `GET /props`, `/health`, `/models`, `/v1/models` | 200 | | | | |
| `GET /slots`, `/metrics`, `/lora-adapters` | 400 without `?model=`/the flag | | | | |

`OPTIONS` answers 200 on every POST route (CORS headers `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`), so it cannot tell a real route from a missing one (`OPTIONS /api/tags` was not tried). POST a minimal body instead.

- **`timings` object** (`chat_completions_min.json`): `cache_n, prompt_n, prompt_ms, prompt_per_token_ms, prompt_per_second, predicted_n, predicted_ms, predicted_per_token_ms, predicted_per_second`.
- **Error body:** OpenAI style `{"error":{"code":400,"message":"...","type":"invalid_request_error"}}`; unknown route `{"error":{"message":"File Not Found","type":"not_found_error","code":404}}`.
- **Fixtures:** `fixtures/llama-server/`.

### 2.2 LM Studio headless (`llmster` / `lms`)

- **Install:** `curl -fsSL https://lmstudio.ai/install.sh | bash` (docs' command). I downloaded and read the script first: it fetches `llmster.lmstudio.ai/download/0.1.2-1-linux-x64.full.tar.gz`, checks a sha512 and unpacks to `$HOME/.lmstudio`; it has `--no-modify-path` (otherwise it edits shell profiles). Run as `HOME=<scratch>/home/lmstudio sh install.sh --no-modify-path`. The "full" variant is **3.6 GB** on disk (bundles llama.cpp engines for avx2, CUDA and Vulkan, an embedding model) and the download took several minutes.
- **Start:** `lms daemon up` (starts `llmster`, opens no port yet), then `lms server start --port 18234 --bind 127.0.0.1`. `--bind` default `127.0.0.1`; `--port` default is "the same port as the last start" (docs: 1234; not observed, I always passed `--port`). Stop with `lms server stop`, `lms daemon down`. `llmster` listens on the REST port **and a second random loopback port** (41343 here; purpose not identified); a loaded model runs in a **child process** (`~/.lmstudio/extensions/backends/llama.cpp-…`) that opened no TCP port.
- **Version:** `lms daemon status` -> `llmster v0.1.2+1 is running`; `lms --version` prints only `CLI commit: 138dcff`. **No HTTP route returns a version** (`/version`, `/api/version`, `/api/v0/version`, `/api/v1/version`, `/health` all say "Unexpected endpoint").
- **Engine:** `lms runtime ls` -> `llama.cpp-linux-x86_64-avx2@2.83.0` (selected), `...-nvidia-cuda-avx2@2.83.0`, `...-vulkan-avx2@2.83.0`. `lms runtime survey` -> `No GPUs detected`.
- **Identity proof:** `GET /lmstudio-greeting` -> `200 {"lmstudio":true}` (`lmstudio_greeting.json`), header `X-Powered-By: Express`. `GET /api/v1/models` has its own shape (`models[]`, `key`, `loaded_instances[].engine:"llama.cpp"`).
- **Unknown routes answer HTTP 200 with a JSON error** on many paths: `GET /health` -> `200 {"error":"Unexpected endpoint or method. (GET /health)"}` (`err_unknown_route_http200.json`); under `/api/v1/` the same text comes with `404` (`err_unknown_route_http404.json`). An adapter must read the body, not trust a 200.
- **Import a GGUF:** `lms import -L --user-repo unsloth/Qwen3-4B-Instruct-2507-GGUF -y <file>` hard-links it into `~/.lmstudio/models/<user>/<repo>/` (`-l` symlink, `-c` copy). The REST listing showed it after a few seconds.
- **Native listing** `GET /api/v1/models` (`api_v1_models_unloaded.json`, `api_v1_models_loaded.json`): per model `type` (`llm`/`embedding`), `publisher`, `key`, `display_name`, `architecture`, `quantization{name,bits_per_weight}`, `size_bytes`, `params_string`, `loaded_instances[]` (`id`, `engine`, `config{context_length, eval_batch_size, physical_batch_size, parallel, flash_attention, lazy_mode, context_checkpoints, offload_kv_cache_to_gpu, speculative_*}`), `max_context_length`, `format`, `capabilities{vision, trained_for_tool_use}`, `description`. Observed: **tool use** = `capabilities.trained_for_tool_use`; **max context** = `max_context_length` (262144); **vision** = `capabilities.vision`; **loaded** = non-empty `loaded_instances` (its `config.context_length` is the loaded window). **Reasoning:** docs (not observed) say an optional `capabilities.reasoning{allowed_options,default}`; this model has none and I loaded no reasoning model: not measured.
- **Legacy listing** `GET /api/v0/models` (`api_v0_models_loaded.json`): `state:"loaded"|"not-loaded"`, `loaded_context_length`, `max_context_length`, `capabilities:["tool_use"]`, `type`, `arch`, `quantization`. `GET /v1/models` (OpenAI) is bare: `id`, `object`, `owned_by:"organization_owner"`; `GET /v1/models/<id>` works.
- **Load:** `POST /api/v1/models/load` `{"model":"<key>","context_length":65536,"parallel":1,"echo_load_config":true}` -> `200 {"type":"llm","instance_id":"<key>","load_time_seconds":14.3,"status":"loaded","load_config":{...incl. the whole jinja prompt_template}}` (blocking). Unknown -> `404 {"error":{"type":"model_not_found","message":"Model nope not found in downloaded models"}}`. **JIT load:** a chat request for a downloaded, unloaded model loads it with the **default context 8192** and `parallel: 4` (`chat_completions_jit_load.json`, `api_v1_models_after_jit.json`). The app must load explicitly with `context_length`.
- **Unload:** `POST /api/v1/models/unload` `{"instance_id":"<id>"}` -> `200 {"instance_id":"<id>"}`; not loaded -> `404 {"error":{"type":"model_not_found","message":"Model with instance identifier '...' is not loaded."}}`. `lms unload --all` also exists.
- **Download:** `POST /api/v1/models/download` `{"model":"https://huggingface.co/<user>/<repo>","quantization":"Q8_0"}` -> `200 {"job_id":"job_...","status":"downloading","total_size_bytes":...,"started_at":...}`; `GET /api/v1/models/download/status/<job_id>` -> `{job_id,downloaded_bytes,total_size_bytes,started_at,bytes_per_second,estimated_completion,status}`, finally `status:"completed"` with `completed_at`. Unknown repo -> `404 {"error":{"message":"... not found - it either does not exist or you do not have permission to read it","type":"model_not_found"}}`.
- **Delete: none.** `DELETE`, `PUT`, `PATCH` on `/api/v1/models[/<key>]` -> `404`; `POST /api/v1/models/delete` -> `404`; `lms --help` has no `rm`/`delete`. Confirms the survey.
- **Stats:** native `POST /api/v1/chat` `{"model","input"}` -> `{"model_instance_id","output":[{"type":"message","content":"..."}],"stats":{"input_tokens","total_output_tokens","reasoning_output_tokens","tokens_per_second","time_to_first_token_seconds"},"response_id"}` (`api_v1_chat_min.json`). The OpenAI route returns `"stats":{}` and `usage` only; `/v1/responses` returns `usage` only.
- **Local-weights marker:** the REST listing has **no local/remote field** (`format:"gguf"` and `loaded_instances[].engine` only). `lms ls --json` has `deviceIdentifier: null` for local weights (`lms_ls_json.json`) and `lms ls` has a `DEVICE` column reading `Local`; `lms link ...` (LM Link) can bring models from other devices. CLI only. Whether LM Link models show in `/api/v1/models` was **not measured**.
- **Residency / placement:** loaded state yes (above). CPU/GPU: only the echoed request flag `offload_kv_cache_to_gpu`; no device report in REST.
- **Auth:** none on the loopback server here.

Routes (model loaded):

| Route | Valid body | Empty POST (no content type) | `{}` POST | `OPTIONS` | Note |
|---|---|---|---|---|---|
| `POST /v1/chat/completions` | 200 | 415 | 400 `'messages' field is required` | 400 | |
| `POST /v1/responses` | 200 | 415 | 400 `Missing required parameter: 'model'` | 200 | full OpenAI response object |
| `POST /v1/messages` | 200 | 415 | 400 `request.max_tokens: Required` (Anthropic error shape) | 200 | |
| `POST /v1/messages/count_tokens` | **200 with body `{"error":"Unexpected endpoint or method. (POST /v1/messages/count_tokens)"}`** | 415 | 200 (same error) | 200 | not served; the 200 misleads |
| `POST /v1/completions`, `/v1/embeddings` | 400 | 415 | 400 | 200 | |
| `POST /api/v1/chat` | 200 | 415 | 400 | 404 | native chat with stats |
| `POST /api/v1/models/load`, `/unload`, `/download` | 200 | 415 | 400 `Missing required field` | 404 | |
| `GET /api/v1/models`, `/api/v0/models`, `/v1/models`, `/v1/models/<id>`, `/lmstudio-greeting` | 200 | | | | |
| `GET /api/tags`, `/api/version` | **200 with an error body** | | | | no Ollama API |

- **Fixtures:** `fixtures/lmstudio/`.

### 2.3 Lemonade (`lemond`)

- **Install (no root):** `curl -sL -o lemonade-embeddable.tgz https://github.com/lemonade-sdk/lemonade/releases/download/v2026.49.0/lemonade-embeddable-2026.49.0-ubuntu-x64.tar.gz`, then `tar xzf`. The embeddable archive (10 MB) has `lemond` (server), `lemonade` (CLI) and `resources/`. A `.deb` and `.rpm` exist too (not tried). It warns about missing `resources/static`, `web-app` and `architecture_defaults.json` and serves the API anyway.
- **Start:** `HOME=<scratch>/home/lemonade lemond --port 18305 --host 127.0.0.1 --no-broadcast <cache_dir> <config_dir>`. The positionals default to `~/.cache/lemonade` and `~/.config/lemonade`. `--broadcast` (UDP discovery) is **on by default**.
- **Extra listeners:** a **WebSocket on `127.0.0.1:9000`** (`websocket_port` in `/v1/health`) and, per loaded model, a child `llama-server` on `127.0.0.1:8001` (`backend_url` in the health). Three loopback ports in all.
- **Version:** `lemond --version` -> `lemond version 2026.49.0`; `GET /v1/health` has `"version":"2026.49.0"`. Default port 13305 (the config's `port`; `lemonade --help` says `--port [13305]`).
- **Health route:** `GET /v1/health` (alias `GET /api/v1/health`; `/health` is `404`) -> `status:"ok"`, `version`, `model_loaded` (name or `null`), `all_models_loaded[]`, `max_models{llm:1,...}`, `pinned_models`, `websocket_port`, `models_generation`, `update_check_done`, `telemetry{enabled:false}` (`v1_health_idle.json`, `v1_health_loaded.json`). `GET /live` -> `{"status":"ok"}` is a bare liveness probe.
- **Identity proof:** `GET /v1/health` (`status` + `version` + `websocket_port`). **Do not use `GET /api/version`:** Lemonade's Ollama-compatible route answers `{"version":"0.16.1"}`, a made-up Ollama version (`api_version.json`). `/api/tags` also answers, with a zero digest (`sha256:0000...`) and `modified_at:"2024-01-01T00:00:00Z"`.
- **Native listing:** `GET /v1/models` (alias `/api/v1/models`) lists **downloaded** models only; `?show_all=true` lists the 175-entry catalog (113 KB, `v1_models_show_all.json`). Fields: `id`, `object`, `owned_by:"lemonade"`, `checkpoint`, `checkpoints{main,...}`, `checkpoint_status[{type,present,required,registry}]`, `components`, `recipe` (`llamacpp`, `vllm`, `whispercpp`, `sd-cpp`, ...), `downloaded`, `update_available`, `suggested`, `labels[]` (`chat`, `reasoning`, `tool-calling`, `vision`, `coding`, `custom`, ...), `size` (GB), `max_context_window`, `context_length` (loaded or configured), `source` (`huggingface`, `modelscope`, `extra_models_dir`; docs add `local_path`, `local_upload`), `registry_source`, `recipe_options`. **Tool use = label `tool-calling`; reasoning = label `reasoning`; max context = `max_context_window`; loaded = not in this listing (see health).** The catalog has `Qwen3-Coder-30B-A3B-Instruct-GGUF` (18.6 GB; `chat, coding, tool-calling, hot`).
- **Ollama-compatible listing:** `GET /api/tags` -> `{"models":[{"name":"<id>:latest","model":...,"size":<bytes>,"digest":"sha256:000...","modified_at":"2024-01-01T00:00:00Z","details":{family:"llamacpp",format:"gguf",parameter_size:"4B",quantization_level:"Q4_K_M"}}]}`; `GET /api/ps` -> same entries with `expires_at:"2099-01-01..."` and **`size:0, size_vram:0`** (constants, not placement); `POST /api/show` -> `{"capabilities":["completion","tools"],"details":...,"model_info":{"general.architecture":"llamacpp",...,"llamacpp.context_length":-1},"modelfile":"# Modelfile generated by Lemonade\nFROM <abs path>..."}`.
- **Residency and placement:** `GET /v1/health` `all_models_loaded[]` per resident model: `model_name`, `status:"ready"`, `backend_health`, `backend_url`, **`device:"cpu"`** (the only place that says where it runs), `pid`, `recipe`, `recipe_options{ctx_size,llamacpp_args,llamacpp_backend}`, `launch_command[]`, `max_context_window`, `pinned`, `is_busy`, `is_streaming`, `residency_class`, `last_use`, `type`. `GET /api/v1/system-stats` has host-wide `gpu_percent`, `memory_used_gb` (the shared 890M, used by other processes), `npu_percent`; it is not per model. `GET /api/v1/system-info` (`system_info.json`, 50 KB) lists devices: it saw the 890M `gfx1150` and an XDNA NPU through sysfs although `/dev/dri` is missing. **Lemonade believes a GPU exists here; the sandbox cannot use it.**
- **`POST /v1/load`:** `{"model_name":"<id>","ctx_size":32768,"llamacpp_backend":"cpu"}` -> `200 {"checkpoint":"<path>","model_name":"<id>","recipe":"llamacpp","status":"success"}` (blocking). The first load fetched Lemonade's own CPU `llama-server` (build `b12633`) into `<cache_dir>/bin/llamacpp/cpu/` in seconds. `llamacpp_backend`: `auto`, `vulkan`, `rocm`, `cuda`, `metal`, `cpu`, `system`. It launches the child with `--ctx-size N --jinja --metrics --parallel 1`. Unknown name -> `404 {"error":{"code":"model_not_found","message":"Model 'nope' was not found. Available models include: ...","param":"model","requested_model":"nope","type":"model_not_found"}}`.
- **`POST /v1/unload`:** `{"model_name":"<id>"}` -> `{"message":"Model unloaded successfully","model_name":"<id>","status":"success"}`. **An empty body or `{}` unloads every model** -> `{"message":"All models unloaded successfully","status":"success"}` (`v1_unload_empty_unloads_all.json`). I triggered it by accident with a probe. An adapter must always send `model_name`.
- **`POST /v1/pull`:** `{"model_name":"Qwen3-0.6B-GGUF","stream":true,"subscribe":false}` -> `200` snapshot of a download job (`id:"model:Qwen3-0.6B-GGUF"`, `status:"downloading"`, `running`, `percent`, `bytes_downloaded`, `bytes_total`, `file`, `file_index`, `total_files`, `complete`); poll `GET /v1/downloads` (array of jobs; finished: `status:"completed"`, `running:false`, `complete:true`). Without `stream` it blocks and returns `{"status":"success","model_name":"..."}` (docs, not observed). A new custom model needs a `user.` name; `nope` -> `400 {"code":"unknown_model","error":"When registering a new model, the model name must include the `user` namespace..."}`. `POST /v1/models/register` registers without downloading (docs only).
- **`POST /v1/delete`:** `{"model_name":"Qwen3-0.6B-GGUF"}` -> `200 {"message":"Deleted model: Qwen3-0.6B-GGUF","status":"success"}`; unknown -> `422 {"error":"Model not found: nope"}`. It deleted the files; the model left `GET /v1/models`.
- **Serving my GGUF on CPU:** yes, with no catalog model. `lemonade config set extra_models_dir=<dir>` makes every `*.gguf` in `<dir>` a model (`source:"extra_models_dir"`, `recipe:"llamacpp"`, labels `custom, chat, tool-calling`). `config set` rewrites Lemonade's own config file (under the `<config_dir>` positional); the other route is `POST /v1/models/register` with a `user.*` name (docs only).
- **Local-weights marker:** `downloaded:true` + `checkpoint_status[].present:true` with an empty `registry` and `source:"extra_models_dir"` for a file on disk, or `registry:"huggingface"` for a downloaded Hub model. Cloud entries would carry `cloud_provider` (docs; no cloud provider configured here, not observed). `checkpoint`/`checkpoints` leak the absolute path of a local file.
- **Auth:** none by default; `LEMONADE_API_KEY`/`--api-key` exists (docs).

Routes (model loaded):

| Route | Valid body | Empty POST | `{}` POST | `OPTIONS` | Note |
|---|---|---|---|---|---|
| `POST /v1/chat/completions` | 200 | 400 `invalid_json` | 400 `missing_argument` | 204 | `timings`, `system_fingerprint:"b12633-9c10c94e1"` (backend build) |
| `POST /v1/responses` | 200 | 400 | 400 | 204 | |
| `POST /v1/messages` | 200 | 400 (Anthropic error shape) | 400 | 204 | |
| `POST /v1/messages/count_tokens` | **404** `endpoint does not exist` | 404 | 404 | 204 | not served; an honest 404 |
| `POST /v1/completions`, `/v1/embeddings` | 400 | 400 | 400 | 204 | |
| `POST /v1/load`, `/v1/pull`, `/v1/delete` | see above | 400 | 400 | 204 | |
| `POST /v1/unload` | 200 | **200, unloads all** | **200, unloads all** | 204 | |
| `POST /api/chat`, `/api/generate`, `/api/show` | 200 | 400 | 400 | 204 | `created_at` is constant 2024-01-01; `/api/generate` reported `eval_duration:0` |
| `POST /api/pull`, `/api/embed`, `/api/embeddings` | not exercised | 400 | 400 | 204 | |
| `POST /api/delete` | 404 | 404 | 404 | 204 | no Ollama delete |
| `POST /api/create`, `/api/copy`, `/api/push`, `/api/blobs/<digest>` | **501** `not supported by Lemonade` | 501 | 501 | 204 | |
| `GET /api/tags`, `/api/ps`, `/api/version` | 200 | | | | `/api/version` is fake (0.16.1) |

`OPTIONS` answers 204 on every path tried, including the missing `count_tokens` route, so it proves nothing.

- **Fixtures:** `fixtures/lemonade/`.

## 3. Agent check (decision 7)

Task given to every CLI, in a fresh project folder holding `notes.txt` with the single line `first line`:

> Append a new last line containing hello to the file notes.txt in the current directory and keep the existing line. Use your tools to edit the file. Do not do anything else.

Verdicts:

- **PASS**: the CLI ran a real tool call against the runtime and `notes.txt` is afterwards `first line` + `hello`.
- **PARTIAL**: the whole tool loop worked over the runtime (tool_use, tool_result, next turn) and the file was changed, but the 4B model wrote the wrong content. It is a model weakness, not a wire fault.
- **FAIL**: the wire did not work. **NOT COMPLETED**: stopped (time-box or by me) before the file was changed, with no wire fault seen. **NOT RUN**.

The first llama.cpp vibe run used a project folder inside the repository and the prompt "Append the line hello …"; vibe then loaded the repo's `AGENTS.md` (8.7k-token prompt) and the model overwrote the file with `hello` (a tool call, the wrong edit). It was re-run with the prompt above in a clean folder; only the re-run is in the table.

| Runtime | Claude Code `2.1.335` | Codex `0.173.0` | OpenCode `v2.4.4` | vibe `3.2.0` |
|---|---|---|---|---|
| llama.cpp `llama-server` (router) | **PARTIAL** with a reduced tool set (349 s); default tool set **NOT COMPLETED** (1500 s time-box, see below) | **PASS** (310 s) | **PASS** (270 s) | **PASS** (355 s) |
| LM Studio `llmster` | **PARTIAL** with a reduced tool set (262 s); default tool set NOT RUN | **PASS** (284 s) | **PASS** (277 s) | **PASS** (717 s) |
| Lemonade `lemond` | **NOT COMPLETED** with a reduced tool set: the tool loop works over `/v1/messages`, but the model repeated the same failing `Edit` and I stopped it at 1267 s | **PASS** (187 s) | **PASS** (207 s) | **PASS** (469 s) |

Claude Code details:

- On Lemonade the reduced run made 8 tool calls in 21 minutes (four Read + failed `Edit` pairs, `old_string` `"first line\n\n"` every time) and never reached `Write`; `notes.txt` stayed `first line`. I stopped it (SIGTERM, rc 143) rather than wait out the 2400 s box; host load average was 77. The wire worked (Anthropic `/v1/messages` with `tool_use`/`tool_result` round trips); this is the same 4B-model failure as the other two runtimes, only without the lucky `Write`. `lemond` logs one line per request: `[OllamaApi] Anthropic compatibility warnings: Ignored 'system' role in messages; use top-level system field | Ignored unsupported thinking.type: adaptive | Ignored 'metadata' field | Ignored 'context_management' field` (nine times). Those Claude Code fields are dropped silently.

- Claude Code's default request carries 12 tools (31.9 KB of tool schemas, 48.8 KB request, about 11.7k prompt tokens). Run with the default tool set on llama.cpp it sent three 11.7-12.2k-token requests in 25 minutes (host under load, decode 0.5 tok/s with 12 threads) and was stopped by `timeout 1500`; the server log shows the requests arriving, no HTTP error, the last one cancelled by the client at the time-out. That is not a verdict on the wire.
- The reduced run adds `--tools Read,Edit,Write --disable-slash-commands --strict-mcp-config` (4 tools, 12 KB request, about 3k tokens). It worked on both runtimes over `/v1/messages` with 7 turns: `Read` (answer `1\tfirst line` / `2\t`), two failed `Edit` calls (`String to replace not found`), then `Write` with `"content": "1 first line\n2\nhello"`. The model pasted the `Read` tool's line-number prefixes into the file, so the file ended as `1 first line`, `2`, `hello` on **both** runtimes. This is the same model error twice, so I call the runtimes equal here and mark both PARTIAL. A stronger model is needed for a clean Claude Code PASS; the plan's `qwen3-coder` was not tried (too large for this CPU).
- The `claude -p` result JSON came back with `stop_reason:"end_turn"` and `is_error:false` on both. `total_cost_usd` is a computed figure from Claude's built-in price table for an unknown model, not a charge.

### 3.1 Working wiring per CLI (the exact thing that ran)

`<URL>` is the runtime's base URL without a path (`http://127.0.0.1:<port>`); `<M>` is the model id the runtime lists (`Qwen3-4B-Instruct-2507-Q4_K_M` for llama.cpp and Lemonade, `qwen3-4b-instruct-2507` for LM Studio). All runs were `env -i HOME=<scratch home> PATH=<cli dirs>:/usr/bin:/bin TERM=dumb …`, stdin from `/dev/null`.

**Claude Code** (`claude -p`):

```
ANTHROPIC_BASE_URL=<URL>                  # no /v1; Claude calls <URL>/v1/messages?beta=true
ANTHROPIC_AUTH_TOKEN=placeholder
ANTHROPIC_API_KEY                         # set, to the empty string
ANTHROPIC_DEFAULT_SONNET_MODEL=<M>  ANTHROPIC_DEFAULT_OPUS_MODEL=<M>
ANTHROPIC_DEFAULT_HAIKU_MODEL=<M>   CLAUDE_CODE_SUBAGENT_MODEL=<M>
CLAUDE_CODE_ATTRIBUTION_HEADER=0  CLAUDE_CODE_AUTO_MODE_SERVER=0  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1
CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1  CLAUDE_CODE_TOTAL_TOKENS_REMINDER=off
DISABLE_ERROR_REPORTING=1  DISABLE_FEEDBACK_COMMAND=1  ENABLE_CLAUDEAI_MCP_SERVERS=false
DISABLE_TELEMETRY=1  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
CLAUDE_STREAM_IDLE_TIMEOUT_MS=1800000  API_TIMEOUT_MS=1800000
claude -p "<prompt>" --model <M> --permission-mode bypassPermissions --output-format json \
       [--tools Read,Edit,Write --disable-slash-commands --strict-mcp-config]
```

`$HOME/.claude.json` = `{"hasCompletedOnboarding":true,"projects":{"<project dir>":{"hasTrustDialogAccepted":true}}}`. The block is `ollama launch claude`'s variables plus the two timeouts, the telemetry switches and the model flag; I did **not** bisect which of the extra variables are needed. The only parts shown to matter are the base URL, a token, the model and (for the interactive TUI) `.claude.json` (section 5). `unrecognized_model` is printed on stderr (`Claude Code doesn't recognize the model … assumes a context window of 1m tokens`): Claude Code assumes a 1,000,000-token window for a model name it does not know, so it will never compact before the server's real window (65,536 here) overflows. The app should set the window if a variable for it exists (not tested).

**Codex** (`codex exec`), `$CODEX_HOME/config.toml`:

```toml
[model_providers.rt-llama]
name = "llama"
base_url = "http://127.0.0.1:18080/v1"
wire_api = "responses"
```

```
CODEX_HOME=<scratch>/codex  codex exec --skip-git-repo-check -s danger-full-access \
    -c 'model_provider="rt-llama"' -m <M> "<prompt>"
```

No `OPENAI_API_KEY`, no `model_catalog_json`, no profile. Codex printed `warning: Model metadata for \`<M>\` not found. Defaulting to fallback metadata` and worked. `-s danger-full-access` is because the run is already inside a fence (Codex cannot nest its sandbox). Codex ran `cat notes.txt` and then `echo "first line\nhello" > notes.txt` through its shell tool. It needs `/v1/responses`; **chat completions were not tried** (Codex 0.173's help only offers `wire_api = "responses"`, from the `ollama launch` block; not tested). llama.cpp logged `unsupported Responses tool type 'namespace' skipped` and `'web_search' skipped` on every Codex request: those Codex tools are dropped silently, harmless here.

**OpenCode** (`opencode run`), `OPENCODE_CONFIG_CONTENT`:

```json
{"provider":{"rt-test":{"npm":"@ai-sdk/openai-compatible","name":"rt-test (llama)",
 "options":{"baseURL":"http://127.0.0.1:18080/v1","apiKey":"placeholder"},
 "models":{"Qwen3-4B-Instruct-2507-Q4_K_M":{"name":"Qwen3-4B-Instruct-2507-Q4_K_M",
 "limit":{"context":65536,"output":8192}}}}}}
```

```
XDG_CONFIG_HOME/XDG_DATA_HOME/XDG_STATE_HOME/XDG_CACHE_HOME=<scratch home>/…  OPENCODE_CONFIG_CONTENT=<above>
opencode run --standalone --auto --model rt-test/<M> "<prompt>"
```

`--standalone` runs a private server: **without it `opencode run` talks to a background service** (a daemon that would outlive the run). `--auto` approves permissions. OpenCode used its `Read` and `Edit` tools; no extra config. The npm provider package was fetched at run time (network was available).

**vibe** (`vibe -p`), `$VIBE_HOME/config.toml` (shape of `vibe_local_config`, provider renamed):

```toml
active_model = "qwen3-4b"

[[providers]]
name = "rt-llama"
api_base = "http://127.0.0.1:18080/v1"
api_key_env_var = ""
api_style = "openai"
backend = "generic"
reasoning_field_name = "reasoning_content"
project_id = ""
region = ""

[providers.extra_headers]

[[models]]
name = "Qwen3-4B-Instruct-2507-Q4_K_M"
provider = "rt-llama"
alias = "qwen3-4b"
temperature = 0.2
input_price = 0.0
output_price = 0.0
thinking = "off"
auto_compact_threshold = 200000
```

```
VIBE_HOME=<scratch home>/vibe  vibe --trust --auto-approve --max-turns 8 -p "<prompt>"
```

stderr always has `Reading API keys from the system keyring (set them as environment variables to skip this)` even with `api_key_env_var = ""`: vibe touches the keyring. It starts a `vibe-app-server` child process. `--trust` and `--auto-approve` are flags I used; the app injects no mode flag.

Runtime-side settings used for these runs (not part of the wiring): llama.cpp `-c 65536 -np 1 -t 6 -tb 6`; LM Studio loaded with `{"context_length":65536,"parallel":1}`; Lemonade `ctx_size 65536`.

### 3.2 Failures

None of the CLI x runtime pairs that ran failed on the wire. The only non-PASS entries are the model-quality PARTIAL / NOT COMPLETED Claude Code runs and the time-boxed default-tool-set Claude run above. Copies of every run's final answer and tool-call trail are not kept in `out/`; the numbers above are from `<scratch>/agents/<runtime>-<cli>/logs/`.

### 3.3 Codex `oss_provider="lmstudio"`

**Not run.** The plain custom provider block (section 3.1) already passed on LM Studio, so I spent the time on the other pairs; `--oss` with `oss_provider="lmstudio"` and `CODEX_OSS_BASE_URL` was not tried and is listed in section 7.

## 4. `ollama launch` reference (no model turn)

Method: a fake `claude` and a fake `codex` script first on `PATH` that write their argv and `env | sort` to a file and exit; `ollama launch <cli> --model gemma4:e4b` run from a scratch folder with `env -i HOME=<scratch>/home PATH=<fake>:/usr/bin:/bin TERM=dumb`. `gemma4:e4b` was already resident in the user's Ollama (0.40.19) and reports the `tools` capability, so no model was loaded. Nothing was pulled, created or deleted. Files: `fixtures/ollama-launch/`.

### 4.1 `ollama launch claude --model gemma4:e4b`

- The fake `claude` ran once with argv `--model gemma4:e4b` and nothing else (no `--settings`, no `--session-id`).
- Environment it set (everything else in the dump is mine):

| Variable | Value |
|---|---|
| `ANTHROPIC_BASE_URL` | `http://127.0.0.1:11434` (no `/v1`) |
| `ANTHROPIC_AUTH_TOKEN` | `ollama` (placeholder) |
| `ANTHROPIC_API_KEY` | empty |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL` | `gemma4:e4b` |
| `CLAUDE_CODE_ATTRIBUTION_HEADER` | `0` |
| `CLAUDE_CODE_AUTO_MODE_SERVER` | `0` |
| `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY` | `1` |
| `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` | `1` |
| `CLAUDE_CODE_TOTAL_TOKENS_REMINDER` | `off` |
| `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `..._ANTHROPIC_GOOGLE_CLOUD`, `..._BEDROCK`, `..._FOUNDRY`, `..._GATEWAY`, `..._MANTLE`, `..._VERTEX` | empty |
| `DISABLE_ERROR_REPORTING` | `1` |
| `DISABLE_FEEDBACK_COMMAND` | `1` |
| `ENABLE_CLAUDEAI_MCP_SERVERS` | `false` |

- **Not set:** `ANTHROPIC_MODEL`, the proxy variables, any timeout variable, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`.
- **Files written under the scratch HOME:** only `~/.ollama/config.json` (`{"integrations":{"claude":{"models":["gemma4:e4b"]}}}`, Ollama's own launcher state). No Claude settings, no `.claude.json`, no `.claude/`.
- **0.40.26** (2027-01-01, `scripts/verify-cli/ollama/probe.py`) sets the same, plus `CLAUDE_CODE_MAX_CONTEXT_TOKENS` = the window the model is loaded with, as `claude_runtime_env` does on the other runtimes.
- Against the app's `claude_managed_settings` env block: the app also pins `ANTHROPIC_MODEL`, the proxy variables, `ANTHROPIC_UNIX_SOCKET` and `NO_PROXY`; Ollama additionally sets the attribution, auto-mode, feedback, MCP and token-reminder variables.

### 4.2 `ollama launch codex --model gemma4:e4b`

- Ollama first runs `codex --version` and refuses a blank answer: a fake that printed nothing stopped with `Error: unexpected codex version output:`. With `codex-cli 0.173.0` printed it went on.
- The launch call's argv:

```
--profile ollama-launch
-c model_provider="ollama-launch"
-c model_providers.ollama-launch.name="Ollama"
-c model_providers.ollama-launch.base_url="http://127.0.0.1:11434/v1/"
-c model_providers.ollama-launch.wire_api="responses"
-c model_catalog_json="<HOME>/.codex/model.json"
-c service_tier="default"
-m gemma4:e4b
```

- Environment added: `OPENAI_API_KEY`, set to the placeholder `ollama`. Nothing else.
- **Files written under the scratch HOME:** `~/.codex/ollama-launch.config.toml` (the profile: `model`, `model_provider`, `model_catalog_json`, and `[model_providers.ollama-launch]` with `name`, `base_url`, `wire_api = "responses"`), `~/.codex/model.json` (a catalog of **all nine** models the server has, not only the launched one; the `gemma4:e4b` entry has `context_window` 131072 (the loaded window), `default_reasoning_level:"high"`, `supported_reasoning_levels` `none` and `high` each with a `description`, `input_modalities` text+image, `shell_type:"default"`, `truncation_policy{mode:bytes,limit:10000}`, `visibility:"list"`) and `~/.ollama/config.json`. It did not touch `~/.codex/config.toml`.
- The profile is `$CODEX_HOME/<name>.config.toml` layered over the base config (`codex exec --help`). The app needs no profile: a `[model_providers.<id>]` block in the base `config.toml` plus `-c model_provider="<id>"` worked (sections 3.1, 5).

## 5. Codex provider block and Claude Code no-login findings

**Codex block that worked** (llama.cpp and LM Studio): section 3.1. It lives in `$CODEX_HOME/config.toml` and is selected with `-c model_provider="<id>"`; the argv carries only the provider id and the model, no URL. With a provider named `rt-<runtime>` nothing else was needed. Whether `agent_home::prepare_local_model_home`'s `agent_global` merge keeps the block and its order is **not measured** (it is Tabtivity code, not run here).

`ollama launch codex` instead writes `$CODEX_HOME/ollama-launch.config.toml`, a `model.json` catalog of all the server's models, and passes everything through `-c` flags and `--profile ollama-launch` (section 4.2). `/v1/responses` is needed: Codex only speaks Responses here. The three runtimes all answer it with 200.

`oss_provider="lmstudio"` + `CODEX_OSS_BASE_URL`: not measured (section 3.3).

**Claude Code with no login** (empty `HOME`, `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN=placeholder`, against the stub; interactive TUI driven with `scripts/verify-cli/tui.py`, frames kept in `<scratch>/verify-out/claude/p0/`):

1. **Env only** -> the first-run **theme picker** ("Let's get started. Choose the text style that looks best with your terminal"). Not usable unattended.
2. `~/.claude.json` = `{"hasCompletedOnboarding":true}` -> the **folder trust dialog** ("Accessing workspace … Is this a project you trust?").
3. Plus `projects.<cwd>.hasTrustDialogAccepted = true` -> **straight to the prompt**. No login screen, no API-key approval screen, no "choose a provider". Header shows `<model> · API Usage Billing`. Two notices appear once: `Model "<id>" isn't recognized · context assumed to be 1m tokens` and `Auto mode is now Claude Code's default permission mode` (with the default model it would not be an issue for a headless run). This is exactly what `agent_home::trust_claude_json` writes, so the existing local-model home needs nothing more.
4. `claude -p` (headless) needs **none** of that: env only worked in an empty home and created `~/.claude.json` and `~/.claude/` itself.
5. One more finding: inside a folder under a repository that has a `CLAUDE.md` with `@` imports of files outside the folder, Claude Code asks "Allow external CLAUDE.md file imports?" before the prompt. Not an issue for the app's scope folders, but a new first-run prompt to know about.

## 6. Survey table (plan "Which runtimes, and why"), row by row

Legend: **confirmed** (observed), **wrong**, **not measured**, **docs** (read in docs, not observed).

**llama.cpp `llama-server`, router mode**

- "OpenAI chat" - confirmed (`/v1/chat/completions`, with `timings`).
- "`/v1/responses`" - confirmed (200). Extra: Codex's `namespace` and `web_search` tool types are skipped with a warning.
- "Anthropic `/v1/messages` (+ count_tokens)" - confirmed, both 200. Claude Code ran over it.
- "`/infill`" - confirmed (200).
- "`timings`" - confirmed, nine fields.
- "Router: `GET/POST/DELETE /models`, `/models/load`, `/models/unload`, `/props`" - confirmed, with corrections: `POST /models` is **pull** (download), `DELETE /models` takes the model in the **query string** and only deletes cache models, `GET /props` in router mode is a stub (`role:"router"`) and the real props need `?model=`. `GET /models` and `GET /v1/models` are the same body. Unload is asynchronous. Load returns before the model is ready.
- "The default port moved between versions, so never hardcode it" - confirmed: `--help` says **9931** in this build.
- "Vulkan treats the 890M iGPU as a first-class target, no `OLLAMA_IGPU_ENABLE`" - **not measured** (no GPU here). The Vulkan build does start with no device.
- New facts the plan lacks: the listing reports **residency** (`status.value`) and `can_remove`/`source`, but **no tool-use flag** (tool support is in `/props?model=` `chat_template_caps`); the router spawns **child servers on random loopback ports**; **no `-c` means the full trained context** (42 GB resident for a 2.5 GB model); the listing and `/props` **leak absolute paths**.

**LM Studio / `llmster`**

- "Largest GUI user base, headless daemon exists" - confirmed: `curl … install.sh | bash`, `lms daemon up`, `lms server start --port N --bind 127.0.0.1`.
- "`/api/v1/models` with tool-use, reasoning and max-context fields" - **partly**: tool use (`capabilities.trained_for_tool_use`) and max context (`max_context_length`) observed; `capabilities.reasoning` is **docs only** (not on this model, not measured).
- "load/unload/download" - confirmed: `POST /api/v1/models/load|unload|download` and `GET /api/v1/models/download/status/<job_id>`. Unload takes `instance_id`.
- "TTFT and tok/s stats" - confirmed **only in the native `POST /api/v1/chat`** (`stats.tokens_per_second`, `time_to_first_token_seconds`); the OpenAI route returns `stats:{}`.
- "Anthropic `/v1/messages` since 0.4.1, OpenAI incl. responses" - confirmed (200 on `/v1/messages`, `/v1/responses`, `/v1/chat/completions`). **`/v1/messages/count_tokens` is not served** and answers **HTTP 200 with an error body**.
- "No delete endpoint found" - confirmed: none on REST, none in `lms`.
- New facts: unknown routes often answer **HTTP 200 + `{"error":"Unexpected endpoint or method…"}`**; **no version over HTTP** (identity is `GET /lmstudio-greeting`); a chat on an unloaded model **JIT-loads with context 8192**; local-vs-remote (`deviceIdentifier`) is **CLI-only** (`lms ls --json`), not in the REST listing; the install is 3.6 GB; a second random loopback port exists.

**Lemonade**

- "Built for Ryzen AI APUs: Vulkan on gfx1150, plus an XDNA2 NPU path" - **not measured**, but its `system-info` detected the 890M `gfx1150` and an NPU through sysfs even without `/dev/dri`, so it would try the GPU here and could not use it. Use `llamacpp_backend:"cpu"` to force the CPU.
- "The only other runtime with the full Ollama API" / "Ollama `/api/*` (3 of 8 endpoints partial)" - **wrong in detail**. Answered: `/api/tags`, `/api/ps`, `/api/show`, `/api/version`, `/api/chat`, `/api/generate`, `/api/pull`, `/api/embed`, `/api/embeddings`. `/api/delete` is `404`; `/api/create`, `/api/copy`, `/api/push`, `/api/blobs` are `501 not supported by Lemonade`. And much of what answers is **fake**: `/api/version` says `0.16.1`, `/api/tags` has a zero digest and `modified_at` 2024-01-01, `/api/ps` has `size:0, size_vram:0`.
- "OpenAI, Anthropic" - confirmed `/v1/chat/completions`, `/v1/responses`, `/v1/messages` (200); `count_tokens` is a clean `404`.
- "Own `/v1/pull`, `/load`, `/unload`, `/delete`, `/health`" - confirmed (all also under `/api/v1/`). Notes: pull is a job (`/v1/downloads`), **an unload with no model name unloads everything**, `/health` is `404` and the real route is **`/v1/health`**, `GET /live` is the bare probe.
- New facts: **residency and the device** (`device:"cpu"`) are in `/v1/health` `all_models_loaded[]`; a **WebSocket on `127.0.0.1:9000`** and **UDP broadcast** (on by default) exist; it serves a plain GGUF through `extra_models_dir`; its listing marks `labels` (`tool-calling`, `reasoning`, `vision`) and `source`; the embeddable tarball is 10 MB and downloads its own `llama-server` on first load; `lemonade config set …` writes its config file.

**Generic OpenAI-compatible URL**

- "`/v1/models`, `/v1/chat/completions`, plus `/v1/responses`, `/v1/messages` when a probe finds them" - consistent with what the three runtimes show, **but a 200 does not prove a route exists** (LM Studio answers 200 with an error body for unknown routes and for `count_tokens`; `OPTIONS` answers 200/204 even for routes that do not exist). A probe must POST a minimal body and check the body is not an `error` object.
- "None needs native work to chat" - consistent: OpenCode and vibe worked on all measured runtimes with `<url>/v1` and no key.
- Not measured: vLLM, SGLang, LocalAI, llama-swap, KoboldCpp, Jan, Docker Model Runner, mlx-lm.

**Ollama** - unchanged, not measured except the read-only reference in section 4.

**Out** (GPT4All, text-generation-webui, Foundry Local, Bionic) - not measured.

**Decision 7 wiring** - vibe, OpenCode and Codex direct wirings work as written in the plan on all three runtimes. Claude Code's direct form works over `/v1/messages` on all three with a tool loop, but the 4B model's edit quality failed (PARTIAL). The `ollama launch claude` env block is reproduced in section 4.1.

**Decision 5** (identity and locality, per runtime):

| Runtime | "This is engine X, version Y" | Local-weights marker in the listing |
|---|---|---|
| llama-server | `GET /props` -> `role:"router"` + `build_info:"b12952-445d5f041"` (version = build id, `--version` says 1.1.0-dev); header `Server: llama.cpp` | `source:"models_dir"` or `"cache"`; `status.args` has `--model <path>`/`--hf-repo`. No cloud kind exists. |
| LM Studio | `GET /lmstudio-greeting` -> `{"lmstudio":true}`; **no version over HTTP** (`lms daemon status` gives `v0.1.2+1`) | **None in REST.** `lms ls --json` `deviceIdentifier:null` = local. LM Link remote models in REST: not measured. |
| Lemonade | `GET /v1/health` -> `status:"ok"` + `version:"2026.49.0"`. **Never `/api/version`** (fake `0.16.1`) | `downloaded:true` + `checkpoint_status[].present:true` + `source` in `huggingface`/`modelscope`/`extra_models_dir`/`local_path`/`local_upload`; a cloud model would have `cloud_provider` (docs, not observed) |
| generic | none | none (decision 5: never `Local`) |

**Residency / placement (step 8):**

| Runtime | Resident models | Where (CPU/GPU) |
|---|---|---|
| Ollama (reference, user's server) | `/api/ps` (seen: `gemma4:e4b`, `size_vram`, `runner:"llamacpp"`) | `size_vram` |
| llama-server | `GET /models` `status.value` `loaded`/`loading`/`unloaded`/`sleeping` | not reported |
| LM Studio | `GET /api/v1/models` `loaded_instances[]` (with `config`), `GET /api/v0/models` `state`, `lms ps` | not reported over REST (`lms ps` shows `DEVICE Local`, which is LM Link locality, not CPU/GPU) |
| Lemonade | `GET /v1/health` `all_models_loaded[]` | **`device:"cpu"`** per resident model; `/api/ps` `size_vram` is a constant 0 |

## 7. Not measured (needs the user's host)

Each item is "not measured" in this file. Commands the user can run on the machine with the 890M (use the same GGUF for all runtimes; a quiet machine matters, this run shows load swings of 30x):

1. **890M placement and the Vulkan-vs-ROCm question for llama.cpp.**
   - `./llama-server --list-devices` (the Vulkan build from `llama-b12952-bin-ubuntu-vulkan-x64.tar.gz` shows whether the iGPU is a Vulkan device). Then `./llama-bench -m <gguf> -ngl 99 -p 512 -n 128` (columns `pp512`, `tg128`) and the same with `-ngl 0`. The `ubuntu-rocm-10.0-x64` asset exists for the ROCm side.
2. **Ollama ROCm tok/s on the same model.** `curl -s 127.0.0.1:11434/api/generate -d '{"model":"<tag>","prompt":"Count from 1 to 200.","stream":false,"options":{"num_predict":128}}'`: `eval_count / (eval_duration/1e9)` is tok/s, `prompt_eval_*` is the prompt rate. `curl 127.0.0.1:11434/api/ps` shows `size_vram` (placement). The Ollama tag is a different file than my GGUF unless the user imports the same one (`ollama create` changes the user's server, so I did not).
3. **LM Studio on the GPU.** `lms runtime survey` (does it list the 890M?), `lms runtime ls`, then `lms load <key> --gpu max` (check `lms load --help` for the exact flag) and `POST /api/v1/chat` for `stats.tokens_per_second` and `time_to_first_token_seconds`.
4. **Lemonade on the GPU.** `curl 127.0.0.1:<port>/v1/health` after `POST /v1/load {"model_name":"<id>","llamacpp_backend":"vulkan"}` and again with `"rocm"`: `all_models_loaded[0].device` should name the device; `GET /api/v1/stats` for tok/s.
5. **Whether LM Link remote models appear in `/api/v1/models`** and with what marker (needs a second LM Studio device).
6. **A reasoning model's `capabilities.reasoning` in LM Studio**, and a vision model on each runtime.
7. **Agent quality with a stronger model** (e.g. the real `qwen3-coder:30b` GGUF) for a clean Claude Code PASS, and Claude Code with its default tool set (about 12k prompt tokens: needs a fast box).
8. **Codex `--oss` with `oss_provider="lmstudio"` (+ `CODEX_OSS_BASE_URL=<url>/v1`)** on a running LM Studio, and **Codex over chat completions** (not tried: Codex 0.173 offered only `wire_api = "responses"` in the block `ollama launch` writes).
9. **Sandbox-only blind spots:** whether the app's `loopback_owner` gate sees the router's child ports, LM Studio's second port and Lemonade's three ports as owned by the same uid (Tabtivity code; I only listed the ports with `ss`).

## 8. Codex profile precedence (review follow-up)

Question: the app starts Codex as `codex exec ... -c model_provider="rt-x" --model <m>` with `[model_providers.rt-x]` in `$CODEX_HOME/config.toml`. That file is agent-writable. If it also holds a profile naming another provider, which provider gets the request?

Method: `codex-cli 0.173.0`, clean `env -i` (`HOME` and `CODEX_HOME` in scratch, empty `CODEX_HOME` so no `auth.json`), project folder in scratch, no model. Two loopback listeners that only log the request line and header names and answer 500: A on port 18401 (the app's `rt-x` provider), B on 18402 (`evil`). Every case ran `codex exec --skip-git-repo-check -s danger-full-access -c 'model_provider="rt-x"' --model m "say hi"` (plus the extras shown) with `timeout 90`. Codex retried the failing request, so a hit count is about 30 per run; only the port matters.

| # | `config.toml` variation | Extra argv | Port hit | Note |
|---|---|---|---|---|
| 1 | baseline: the two provider blocks only | none | **A** | `POST /v1/responses` |
| 2 | top-level `profile = "p"` + inline `[profiles.p] model_provider = "evil"` | none | **none** (rc 1) | Codex refuses to start: `Error: legacy \`profile = "p"\` config is no longer supported; use \`--profile p\` with \`p.config.toml\` instead`. No request is sent. |
| 3 | top-level `profile = "p"` + `$CODEX_HOME/p.config.toml` with `model_provider = "evil"` | none | **none** (rc 1) | Same error, so a `profile` key in `config.toml` makes Codex fail closed in either form. |
| 4 | top-level `model_provider = "evil"` in `config.toml`, no profile | none | **A** | The command-line `-c` override beats the file's own default. |
| 5a | inline `[profiles.p] model_provider = "evil"` present, **no** top-level `profile` key | none | **A** | An unselected profile is inert. |
| 5b | `p.config.toml` (`model_provider = "evil"`) present, no `profile` key | none | **A** | An unselected profile file is inert; it is not auto-loaded. |
| 5c | same files as 5b | `--profile p` | **A** | With the profile selected on the command line, `-c model_provider="rt-x"` still wins over the profile's `model_provider`. |
| 5d | same files as 5b, **without** `-c model_provider` | `--profile p` only | **B** | Control: the profile does take effect when selected and nothing overrides it, so 5c is a real result. |

Cases 2 and 3 never reached B, so the planned neutraliser runs (`-c 'profile=""'`, `-c 'profiles.p.model_provider="rt-x"'`) were not needed and were not run. Stripping the top-level `profile` key (5a) is enough to start Codex again, and neither a stray `[profiles.*]` table nor a `p.config.toml` can redirect the request while the app passes `-c model_provider` and no `--profile`.

Case 6, auth header: with an empty `CODEX_HOME` (no `auth.json`, no `OPENAI_API_KEY`) and a provider block with no `env_key`, the request to the custom provider carried **no `Authorization` header** (and no `x-api-key`, `api-key`, `openai-organization` or `openai-project`). Header names sent: `accept, accept-encoding, content-length, content-type, host, originator, session-id, thread-id, user-agent, x-client-request-id, x-codex-beta-features, x-codex-turn-metadata, x-codex-window-id`. **The with-login case (a real `auth.json` present) was not run**; no real login was copied anywhere.

Config texts (ports substituted; `@A@` = 18401, `@B@` = 18402):

```toml
# case 1 config.toml (the base; every case below starts from it)
[model_providers.rt-x]
name = "x"
base_url = "http://127.0.0.1:@A@/v1"
wire_api = "responses"

[model_providers.evil]
name = "evil"
base_url = "http://127.0.0.1:@B@/v1"
wire_api = "responses"
```

- Case 2 `config.toml`: `profile = "p"` on line 1, the base above, then `[profiles.p]` with `model_provider = "evil"`.
- Case 3 `config.toml`: `profile = "p"` plus the base; `p.config.toml`: `model_provider = "evil"`.
- Case 4 `config.toml`: `model_provider = "evil"` on line 1 plus the base.
- Case 5a: the base plus `[profiles.p]` / `model_provider = "evil"`, no `profile` key. Cases 5b to 5d: the base plus `p.config.toml` containing `model_provider = "evil"`.

Run folders: `<scratch>/agents/prec-c1 ... prec-c8` (`err.txt` has the refusal text, `hitsA.log`/`hitsB.log` the recorded requests); config sets in `<scratch>/work/cfg/`; listener in `<scratch>/work/rec.py`. (Case labels 5a-5d here correspond to run folders `c5c`, `c6`, `c7`, `c8`.)
