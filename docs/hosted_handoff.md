# Tabtivity Hosted — handoff

> **Status (screened against code 2026-11-22):** REFERENCE (build log, history; do not rewrite). Every step it records is in `develop` since the merge `4ed492a5d` (2026-10-11); the worktree/branch `hosted` it names is gone. The live steps it lists are still owed (`server.md` § Live runs owed). Not live-tested.


*One section per phase of [`tabtivity_hosted_plan.md`](tabtivity_hosted_plan.md).
Each phase's agent appends its own section; nothing here was run live unless a
section says so. Worktree: `.claude/worktrees/hosted`, branch `hosted`,
created from `develop` at `f3efd50b`.*

## P0

*Written 2026-10-03 by the P0 agent. Base `f3efd50b`. Nothing run live.*

### Commits

| Commit | Content |
|---|---|
| `161b41a0` | `src-tauri/src/services/command_class.rs` (the class table + four tests), its `pub mod` in `services/mod.rs`, its `docs/filemap_backend.md` row. |
| the commit after it | this section, the plan's P0 bullet struck. |

Q1, Q3, Q4 and all of §12 were answered before P0 started (plan §14); P0 did
not reopen them.

### What was built

`services::command_class` — `AppHandle`-free, as §3.3 and the P2 dispatcher
need it:

- `enum CommandClass { Core, Client, Admin, Off(OffReason) }` with
  `as_str()` wire tokens (`core` / `client` / `admin` / `off`) and `is_core()`.
- `enum OffReason { OsKeychain, WholeDocumentSave, HeadlessOwner, LocalCliFiles }`
  with `as_str()` tokens (`os-keychain`, `whole-document-save`,
  `headless-owner`, `local-cli-files`) — the "named reason" §3.3 asks `off`
  to refuse with; the frontend turns the token into an i18n sentence later.
- `static TABLE: &[(&str, CommandClass)]`, one row per registered command,
  keyed by the **bare command name** (what `invoke` passes; Tauri already
  requires it to be unique), grouped by `commands/*.rs` file in the order
  `lib.rs` lists them.
- `class_of(name) -> Option<CommandClass>`, `all()`, `names_in(class)`.

**Counts, from the actual registration, not the plan's 658:** 683 commands
→ 539 `core`, 84 `client`, 51 `admin`, 9 `off` (after the review below:
536 / 84 / 54 / 9; after the P1 review applied the user's three decisions of
2026-10-03: **521 / 85 / 68 / 9**). The plan's §1, §3.3, §4.3 and
§14 still say 658 (and 388/57/211); those are the 2026-09-29 numbers and were
left as history — the P0 bullet carries the current count.

### The completeness test (the gate)

`tests::registered_commands()` reads `include_str!("../lib.rs")`, finds
`generate_handler![`, and collects every `commands::…::name` token up to the
line that starts with `])`, ignoring `//` comments (one entry carries a
trailing `// deprecated` comment). Four tests:

- `every_registered_command_has_a_class` — the one §3.3 asks for; names the
  missing commands.
- `every_classified_command_is_registered` — a row for a removed command fails
  too, so the table cannot rot.
- `table_has_no_duplicate_rows`.
- `the_examples_of_the_plan_hold` — one representative per §3.3 cell.

Verified negative: deleting the `pty_write` row makes three of the four fail,
the first with the missing name in its message.

The parser only understands `commands::a::b` paths. If someone registers a
command through another path, the test says so (`unexpected entry in
generate_handler!`) rather than silently skipping it — extend the parser then,
do not loosen it. When P1/P2 replace the list with the `tabtivity_commands!`
macro of §3.2, the macro should **emit this table** (or be generated from it)
and this parser goes away; until then the two lists are kept in step only by
the test.

### Classification decisions worth knowing

The module header documents the rows that look misplaced. The short list:

- **Whole-document saves are `off`** (`WholeDocumentSave`): `save_settings`,
  `save_boxes`, `save_default_apps`, `save_tab_layout`. The headless owner
  (H1, on `develop`) already refuses `save_tab_layout` once a scope is
  versioned and gives the other three CAS/patch siblings (`patch_settings`,
  `patch_default_apps`, `workspace_sync`), which are `core`.
- **`mobile_desktop_respond` is `off`** (`HeadlessOwner`): it is the window
  answering the phone, which H3 made the owner's job; no browser client should
  take that role.
- **`agent_login_import` and `agent_global_import` are `off`**
  (`LocalCliFiles`): both read *this computer's* `~/.claude`/`~/.codex`/
  `~/.gemini`. On a server the user signs in through sign-in tabs (§5.1). A
  P5 Tauri-shell Connect mode could revive them as `client`.
- **Only the keychain *unlock* pair is `off`** (`keyring_state`,
  `keyring_unlock`). Every `*_password_state` / `*_forget_password` /
  `*_has_saved_password` command is `core`: §6.8 moves the opt-in store off the
  OS keychain, the commands' meaning survives. The `vpn_*` ones are `admin`
  with the rest of OpenVPN.
- **Rust-raised file dialogs stay `core`** (`mail_attach_pick`,
  `mail_pgp_import_pick`, `mail_contacts_import`, `mail_contacts_export`,
  `mail_attachment_save`): the bytes are the daemon's. P2's server-side file
  picker (§3.5 transport table) must replace the dialog in these five bodies
  (`app.dialog()` in `commands/mail.rs`). *Corrected in review:* this list
  originally also named `export_project`, `remote_download_to` and
  `calendar_read_ics`/`calendar_write_ics`; those take a path the **frontend**
  picked through `@tauri-apps/plugin-dialog` (`ProjectExportDialog.tsx`,
  `FileTree.tsx`, `CalendarPane.tsx`), so P2 replaces the picker on the
  frontend side for them, not in Rust.
- **`system_monitor_snapshot` is `core`** (host-aware: a project's remote host,
  else the daemon's machine); the bare this-machine `monitor` readings
  (`gpu_memory_snapshot`, `gpu_process_snapshot`, `machine_load_snapshot`),
  `debug_app_resource_usage`, the `webview_renderer_*` family and
  `get_net_usage`'s siblings follow §3.3's "sysstat/gpustat of *this* machine"
  → `client`. `get_net_usage(project_id)` itself is `core` (the sampler runs
  where the project runs). If the user wants the *server's* load in the
  header, that is a P2 UI question, not a table change.
- **Containers are `admin`** (`sandbox_preflight`, `set_project_sandbox`,
  `set_project_sandbox_spec`) per §9 ("the Docker socket is root on the host";
  rootless Podman is P5). `register_host_bound_tab` is `core` (a grant file in
  the state dir).
- **`install_ollama` is `admin`** (sudo + systemd service); the agent CLI
  installs (`install_agent`, `update_agent`, …) were `core` because they
  install into Tabtivity's own install home (`services::agent_install`).
  *Flipped in the P1 review (user decision 2026-10-03): every CLI
  install/update/remove is `admin`, and so is the shared Ollama's model
  management — see § P1 review.*
  *Corrected in review:* `install_vibe` is `core` too but **not** for that
  reason — it runs `curl … | bash` into the daemon user's own `$HOME`
  (`~/.vibe`, `ensure_vibe_ollama_model` appends to `~/.vibe/config.toml`);
  still bounded by that uid.
- **`dev_build_*` are `admin`**, `app_build_commit` `core`. *Corrected in
  review:* `dev_todo_*` are `admin` as well — they read and write `todo/*.md`
  under `dev_build::SOURCE_ROOT`, a checkout path baked into the binary at
  build time (the server's, not a user's).
- **Mobile host plumbing is `admin`** (`mobile_host_apply`,
  `mobile_host_status`, `mobile_tailscale_serve_status`,
  `mobile_verify_tailscale_serve`): starting the per-user unit is the admin
  helper's job on a server (§3.1). Pairing (`mobile_admin`), the opaque-id
  minting and the global inbox listing are `core`; `global_inbox_open/reveal`
  and the desktop-images pair are `client`.
- **The whole `workspace` command module is `client`** (OS virtual desktops,
  window show/hide, the super key, Wi-Fi SSID / connection type / network
  identity), as is `switch_project_runtime` (hides and shows OS windows).
- **`ide`, `apps` (except the two default-app map commands and
  `run_script_detached`), `printing`, `presenter`, `subwindow`,
  `screenshot`, `clipboard`, `browser`'s live-window commands** → `client`.
  `browser_check_url` and `browser_reader_fetch` are `core` (policy gate +
  a network fetch from the daemon).

### Gates (worktree, 2026-10-03)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + both bundles) |
| `npm test -- --reporter=dot` | **691 files, 7045 tests, all pass** when run alone. A first run concurrent with `cargo clippy` showed 41 timeouts in 5 files — CPU contention, not a regression; re-run alone was clean. |
| `cargo test -q` | green; `command_class` adds 4 tests (3238 others filtered in the targeted run) |
| `npm run lint` | 0 errors, **31 pre-existing warnings** (`no-explicit-any` and friends in 18 files none of which P0 touched — `TableView.tsx`, `YamlGrid.tsx`, `Deck*.tsx`, `PdfViewer.tsx`, `FileBrowser.tsx`, `FileTree.tsx`, `ProjectFilesView.tsx`, `CalendarIndicator.tsx`, `TodoIndicator.tsx`, `VpnPasswordPrompt.tsx`, `SystemMonitorPane.tsx`, `TerminalView.tsx`, `TodoAgendaRail.tsx`, `notebook.ts`, `mobile-web/.../Terminal.tsx`). They are on `develop` at `f3efd50b` as well; AGENTS.md says the gates sit at zero warnings, so someone should look — not P0's to fix. |
| `cargo clippy --all-targets -- -D warnings` | "No issues found" |
| `scripts/brand-check.sh` | green |
| `scripts/privacy-check.sh` | green (also ran in the pre-commit hook) |
| `git diff --check` | clean |

The post-commit hook queued the usual frozen dev build and printed that the
*running* sidecar's embedded PWA differs from this worktree's fresh
`mobile-dist/` — expected for a worktree build; nothing was started or
stopped.

### Deferred / for P1 and P2

- **Nothing of §3.3 is left.** No `tabtivity_commands!` macro, no
  `commandClasses.ts`, no `server_capabilities` — all P1/P2 by the plan.
- P2's `commandClasses.ts` generator: emit from `command_class::all()` (a
  `build.rs` step or a `cargo test`-checked committed file, like the
  `untested` register). The wire tokens are already fixed by `as_str()`.
- P2's `server_capabilities` should carry `(name, class, off_reason?)` for
  every row plus `HOST_OS`; `names_in(CommandClass::Core)` is the dispatcher's
  allowlist. Make the daemon check `class_of(cmd) == Some(Core)` **before**
  argument parsing, so an unknown name is refused, never defaulted.
- P1's seven `AppHandle`-taking services and `terminal/mod.rs` (§3.2) are
  untouched here.
- Gotcha: the table is by bare name, so if two modules ever define the same
  command name Tauri fails first — but a renamed command needs its row renamed
  too (the stale-row test tells you).
- Gotcha: `rtk` rewrites what Bash prints; read `command_class.rs` through
  `rtk proxy cat` or the Read tool when checking rows.

## P0 review

*Written 2026-10-03 by the P0 reviewer. Range reviewed `f3efd50b..8d4e4384`;
fix `e4ce7f26`; this section the commit after it. Nothing run live.*

### What was checked

- **Classification**, by reading command bodies, not names: every command
  in `agents`, `apps`, `browser`, `calendar` (fetch/ics), `credentials`,
  `debug`, `exec_trust`, `fs` (external paths), `markdown`, `mobile_control`,
  `monitor`, `net_usage`, `network`, `ollama` (install/run/model management),
  `openvpn`, `projects` (sandbox, remote-control, compute hosts, saves),
  `project_runtime`, `remote`, `root_mcp`, `skills`, `spell`, `ssh`,
  `terminal` (`pty_spawn`, `register_host_bound_tab`, tmux), `vm`
  (`remote_download_to`), plus a sweep of the remaining modules and the
  services behind them (`agent_install`, `sandbox`, `spell`, `dev_todo`,
  `mobile_control::protocol::AdminRequest`, `browser_engine`'s hop gate).
  Also: every `opener::open` / `app.dialog()` / `arboard` call site in
  `commands/` against its row (all `client`, or one of the five documented
  mail dialogs); `exec_trust::require` sits in `format_source` and
  `compile_tex`. The four `Off(WholeDocumentSave)` rows are exactly the saves
  `headless_owner_plan.md` H1 refuses or replaces by CAS.
- **The completeness test**, with three mutations, each reverted: a
  `#[cfg(unix)]` line inside `generate_handler!`, a `crate::commands::…`
  path, and a renamed table row. All three fail loudly (the first two on the
  `unexpected entry` assert, the third naming the row). The `> 600` floor
  guards the zero-parse case; the handler list has no `#[cfg]` today (686
  `commands::` tokens in the range = 683 entries + 3 in comments).
- Code: `AppHandle`-free, matches `services/` style, file-map row accurate.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | medium | `dev_todo_groups/read/write` were `core`: they read and write `todo/*.md` under `dev_build::SOURCE_ROOT`, a checkout path baked in at build time — the server's filesystem, same lane as `dev_build_*`. | fixed `e4ce7f26` → `admin` |
| 2 | low (docs) | Module notes and handoff said `export_project`, `remote_download_to`, `calendar_read_ics`/`write_ics` raise Rust-side dialogs; only the five `mail_*` ones do, the others take a frontend-picked path. P2 would have looked in the wrong place. | fixed `e4ce7f26` + this section |
| 3 | low (docs) | Handoff said `install_vibe` installs into the state dir like `install_agent`; it is `curl … \| bash` into the daemon user's `$HOME`. Class unchanged (uid-bounded). | fixed `e4ce7f26` + this section |

No `core` row was found that reaches another user's data, machine-wide
state, or runs project code outside `exec_trust`. Raw paths and ids in
`core` commands are the §4.3 relaxation (own user, own daemon); the phone
API's `mobile_control` invariant is untouched (`mobile_opaque_id` mints, the
sidecar's admin socket is per user).

### Open judgment calls (not flipped)

- **Ollama model management** (`pull_ollama_model`, `delete_ollama_model`,
  `load_ollama_model`, `stop_ollama_model`, `pause_ollama_pull`) is `core`.
  Against a *per-user* `ollama serve` that is right; against one shared
  system `ollama.service` (which `ensure_ollama_running` tries to
  `systemctl start` first on Linux) one user deletes everyone's models. The
  §4.4 loopback inventory already has "per-user ollama on 11434" as an open
  item — decide there, then revisit these rows (→ `admin` if shared).
- **`list_recent_downloads(paths)`** is `core` but the frontend feeds it the
  *desktop's* Downloads folder; on a server it lists the server-side path. A
  browser cannot list the client's downloads either, so P2 probably hides
  the feature (→ `client`) rather than serving it.
- **`switch_project_runtime`** is `client` (hides/shows OS windows) but its
  body also runs `brand_migration::project::on_project_open` and reads
  `projects.json`. A browser adapter that hides it drops the per-project
  migration — P2 should split the daemon half out. Not a class error, a
  mixed body.
- **`install_agent_remote*`** (`core`) resolve their target through
  `global_machines::find_by_id`, whose module is `admin`. Fine if admin
  machines are visible to users; otherwise these two fail on a server.
- **Fetchers** (`browser_reader_fetch`, `markdown_remote_image`,
  `calendar_fetch_ics`, `caldav_*`) fetch from the daemon. `browser_engine`
  blocks loopback/private *redirect* hops but allows the user's own hop 0,
  so a user can point the daemon at another user's loopback listener. §4.4
  files that under "every user has a shell" — same residual, nothing new.
- **`ensure_ollama_running`** attempts `systemctl start ollama` (system
  unit) before a user-level `ollama serve`; harmless without polkit rights,
  left `core`.

### Gates (worktree, 2026-10-03, after `e4ce7f26`)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` (alone) | 691 files, 7045 tests, all pass |
| `cargo test -q` | 3408 passed, 2 ignored |
| `npm run lint` | 0 errors, 31 warnings — the same pre-existing ones P0 listed, none in P0/review files |
| `cargo clippy --all-targets -- -D warnings` | No issues found |
| `scripts/brand-check.sh` | green |
| `scripts/privacy-check.sh` | green (and in the pre-commit hook) |
| `git diff --check f3efd50b HEAD` | clean |

## P1 (crate split, part 1) (partial)

*Written 2026-10-03 by the P1 crate-split agent. Base `a2f9f7f5` (P0 + review).
The headless-owner half of P1 (H0–H3) was already on `develop`; this section is
only the §3.2 extraction. Nothing run live.*

### Commits

| Commit | Content |
|---|---|
| `8c4e689a` | The `app-core` crate (`src-core/`): `CoreCtx`, `CoreState`, `EventSink`, `Caller`, `ClientId`, `rt`; `src-tauri/src/tauri_host.rs` (Tauri as the sink, `Ctx` extractor, `install`); `lib.rs` builds `CoreState`; CI tests/lints the crate. |
| `f3477d51` | `brand.rs` and the ten leaf services move into the crate; the desktop re-exports them. Brand tooling follows the file. |
| `84d3991d` | `terminal/mod.rs` emits through `CoreCtx`. |
| `d160cd70` | The seven services → `CoreCtx`; `commands/{git_peer,remote,project_runtime}.rs` → `Ctx`; the `tauri::async_runtime` users among services → `app_core::rt`. |
| `e174948e` | `commands/terminal.rs` → `Ctx`; `CONVERTED_COMMAND_FILES` + its guard test. |
| `e59074e0` … `643d17a0` | One commit per command file (17): projects, sync, fs_watch, disk_usage, usage_stats, caldav, credentials, network, hpc_ws, ssh, git, agent_prompts, agent_tasks, app_update, project_transfer, pdf_markup, os_clock. |
| `331f5403` … `0b8baf43` | One commit per file: agents, spell, tex, vm, openvpn, copilot (`Window` → `ctx.caller`), ollama (`complete_text` → `emit_to_caller`). |
| `a23d0185` | `mobile_control.rs` + `root_mcp.rs` together with the `lib.rs` change that hands both the system `CoreCtx` at setup. |
| `be19e3f5` | `mail.rs`: 69 commands → `Ctx`; the five Rust-raised dialogs keep an `AppHandle`, so the file is not in the guard list. |
| `f1f8a761` | the frontend tests and tooling follow the moved files (see Gates). |
| the commit after | this section, the plan's P1 bullet. |

### Crate layout

```
Cargo.toml                 workspace: members = ["src-core", "src-tauri"]
src-core/                  package `app-core`, lib `app_core`   ← the plan's "tabtivity-core"
  Cargo.toml               no `tauri`, ever; deps the moved modules need (+ rustls as a dev-dep)
  src/lib.rs               brand, ctx, rt, services; re-exports the ctx types
  src/brand.rs             moved as-is (the ONE place the name is spelled; build.rs includes it by path)
  src/ctx.rs               CoreCtx / CoreState / EventSink / Caller / ClientId / NullEvents / RecordingEvents
  src/rt.rs                spawn / spawn_blocking / block_on over the host-installed tokio handle
  src/services/mod.rs      agent_usage big_folders fence_scope git_guard remote_agents
                           schedule_usage text_completion vm_proxy web_safety webkit_a11y
src-tauri/                 the desktop host (unchanged package `tabtivity`, lib `app_lib`)
  src/tauri_host.rs        TauriEvents, install, system_ctx, Ctx (CommandArg), CONVERTED_COMMAND_FILES
  src/lib.rs               `pub use app_core::brand;` + the macros; `core_state(...)`; `tauri_host::install` first in setup
  src/services/mod.rs      `pub use app_core::services::<x>;` for each moved module
```

**Why `app-core`, not `tabtivity-core`.** `scripts/brand-check.sh` forbids the
app's name in code, and every `tabtivity_core::` path would be a hit; the
desktop lib is `app_lib` for the same reason. Rename when the brand rule says
so, not before.

**Why only ten services moved.** `scripts`-free dependency closure
(`deps.py`, not committed): 126 `crate::commands::…` references from
`services/` (plus `storage → brand_migration → commands::git`,
`paths → agent_bin → commands::agents`) pin almost everything to the desktop
crate until the command bodies move too. Moving a module means: nothing it
reaches via `crate::` is still in `src-tauri`. P3's finishing move is therefore
mostly one big closure, not many small ones — convert bodies first (this
section's pattern), then move whole subtrees.

### `CoreCtx` design (as built)

```rust
pub struct CoreCtx { pub state: Arc<CoreState>, pub events: Arc<dyn EventSink>, pub caller: Caller }
pub enum Caller { System, Local(ClientId), Client(ClientId) }      // client() -> Option<&ClientId>
pub struct ClientId(String);  // desktop: the window label; ClientId::MAIN == "main"
pub trait EventSink: Send + Sync {
    fn emit_json(&self, event: &str, payload: String);            // broadcast
    fn emit_json_to(&self, client: &ClientId, event: &str, payload: String);
}
impl dyn EventSink { fn emit<S: Serialize>(..); fn emit_to<S: Serialize>(..) }  // serialize ONCE
impl CoreCtx { fn get<T>(&self) -> &T; fn emit(..); fn emit_to(..); fn emit_to_caller(..); fn with_caller(..); fn system(..) }
```

- `CoreState` is a **type-keyed map** (`manage` builder / `get` panics like
  Tauri's `State` / `try_get`), not named fields: the singleton types still
  live in `commands/*.rs` (`RegistryState`, `MailState`, …) and could not be
  named from the core. `lib.rs::core_state` fills it with **clones of the same
  `Arc`s Tauri manages** — never two values, or the two halves of the app see
  different state. `core_state_types_are_distinct` guards the keying (two
  aliases over one `Arc<Mutex<HashMap<String, …>>>` would collide). P3 may turn
  the hot ones into fields once their types are in the core.
- The plan's `ClientTarget` is `ClientId`: a broadcast is `emit`, one client is
  `emit_to`. Nothing needed a third shape yet.
- Payloads cross the sink **already serialized** (`emit_str`/`emit_str_to` on
  the Tauri side), so the terminal output path pays no second serialization.
- `rt::install(handle)` is called from `tauri_host::install` with Tauri's
  runtime; with nothing installed `rt` uses the current runtime, else a lazy
  fallback — `tauri::async_runtime`'s own semantics, so `block_on` from a
  runtime worker still panics exactly as before.
- **`Ctx` (src-tauri) is a newtype over `CoreCtx`** because the orphan rule
  forbids `impl CommandArg for CoreCtx` outside Tauri. It derefs; a body that
  needs the owned context writes `ctx.0.clone()`. Its caller is
  `Caller::Local(<calling webview's label>)` — the window label comes from the
  invoke, never from payload (the `pty_set_visible` rule, now the extractor's).
- `tauri_host::system_ctx(&app)` is the bridge for `lib.rs` hooks and the
  not-yet-converted callers.

### What "converted" means, and the guard

A `commands/*.rs` file is converted when nothing of `tauri` is left in it but
the `#[tauri::command]` attribute: no `use tauri::…`, so no `State`,
`AppHandle`, `Window`, `Emitter`, `Manager`, `async_runtime`. The body then
depends only on `Ctx`/`CoreCtx`, and P2's dispatcher can call it as a plain
function (`#[tauri::command]` leaves the fn callable) with a `Caller::Client`
context — the attribute is the only thing P3 removes when the body moves.
`tauri_host::CONVERTED_COMMAND_FILES` lists them;
`converted_command_files_stay_tauri_free` fails if one slides back. Add a file
to the list in the commit that converts it, never before.

Conversion was mechanical (`convert_cmds.py`, scratch, not committed):
`app: AppHandle` → `ctx: Ctx`; `x: State<'_, T>` → removed, `let x =
ctx.get::<T>();` first in the body, `x.inner()` → `x`; `&app` → `&ctx`,
by-value `app` → `ctx.0.clone()`, `app.emit` → `ctx.emit`;
`tauri::async_runtime::` → `app_core::rt::`; helper fns `app: &AppHandle` →
`ctx: &CoreCtx`. Hand work: `Window`-taking commands (`pty_set_visible`,
`complete_text`, the six `copilot_*`) read `ctx.caller`; commands that call
another command directly pass `ctx` on (`mail_search → mail_headers`); a
spawned thread that outlives the call clones the context first (`watch_dir`).

### Converted / remaining

**Converted (in `CONVERTED_COMMAND_FILES`, 56 files):** `agent_prompts.rs`, `agent_tasks.rs`, `agents.rs`, `app_update.rs`, `boxes.rs`, `brand_migration.rs`, `caldav.rs`, `calendar.rs`, `copilot.rs`, `crash.rs`, `credentials.rs`, `default_apps.rs`, `disk_usage.rs`, `exec_trust.rs`, `format.rs`, `fs_watch.rs`, `git.rs`, `git_fork.rs`, `git_hosting.rs`, `git_peer.rs`, `git_publish.rs`, `git_pull.rs`, `global_machines.rs`, `hpc_ws.rs`, `local_loss.rs`, `markdown.rs`, `mobile_control.rs`, `monitor.rs`, `net_usage.rs`, `network.rs`, `ollama.rs`, `openvpn.rs`, `os_clock.rs`, `pdf_markup.rs`, `power.rs`, `project_runtime.rs`, `project_transfer.rs`, `projects.rs`, `python.rs`, `remote.rs`, `root_mcp.rs`, `search.rs`, `settings.rs`, `sheets.rs`, `skills.rs`, `slurm.rs`, `spell.rs`, `sqlite.rs`, `ssh.rs`, `sync.rs`, `synctex.rs`, `terminal.rs`, `tex.rs`, `timer.rs`, `usage_stats.rs`, `vm.rs`.

Of these, 30 needed nothing (their bodies never touched Tauri); the plan's
"388 move as they are" is them.

**Remaining (`commands/*.rs` still reaching Tauri):**

| File | What is left | Class / note |
|---|---|---|
| `mail.rs` | 5 Rust-raised dialogs (`app.dialog()`) keep an `AppHandle`; the other 69 commands take `Ctx` | core — P2's server-side picker replaces the five bodies |
| `fs.rs` | 17 `State` params are convertible; 4 commands return `tauri::ipc::Response` and 1 takes `ipc::Request` (`fs.rs:1580/1702`) | core — the binary-frame transport of §3.5 (P2) decides their shape; convert the rest then |
| `apps.rs` | `start_file_drag(Window)` + the drag plugin; the default-app map and `run_script_detached` are core | mixed — split the file or convert the core part |
| `browser.rs` | live-window commands build webviews; `browser_check_url`, `browser_reader_fetch` are core | mixed — same |
| `debug.rs` | webview/renderer introspection | client |
| `workspace.rs`, `subwindow.rs`, `presenter.rs`, `screenshot.rs`, `clipboard.rs`, `printing.rs`, `print_native.rs`, `pdf_clip.rs`, `ide.rs` | window / OS / dialog work | client — stay in `src-tauri` by the table |

Services still taking Tauri: only `window_service.rs` (`WebviewWindow`,
client by design). `grep -rn 'tauri' src-tauri/src/services` finds nothing
else but prose.

### Gotchas for P2 / P3

- **A Tauri `emit` is a broadcast to every webview**, and the terminal uses
  that: `terminal-output:<label>` is a *name*, not a target. Keep the names
  until the browser client speaks; the daemon's sink can then route by
  `ClientId` and drop the suffixing (`terminal/mod.rs::emit_output`).
- **`Caller::System` has no client.** `pty_set_visible` and the `copilot_*`
  commands refuse it; `emit_to_caller` degrades to a broadcast. A dispatcher
  must always build `Caller::Client(id)` for an incoming call.
- **`CoreState::get` panics for an unmanaged type** (Tauri's contract). The
  daemon must manage every type `lib.rs::core_state` manages, or `try_get`.
  The mobile desktop bridge already uses `try_get` for `MailState`.
- **Sync commands may spawn**: `app_core::rt::spawn` works from any thread
  once `install` ran; in a daemon call `rt::install` before serving.
- **The lib tests take ~12 min** on this machine; run them alone, never beside
  `npm test`.
- The `text_completion` tests need a rustls provider in whichever binary
  runs them (`tests::client` installs ring); a future daemon binary must call
  `mail_engine::install_crypto_provider()` before any `reqwest` client, as
  `lib.rs::run` does.
- `scripts/backend-stale.sh` only looks under `src-tauri/`; a `src-core/` edit
  is a backend edit too but is not yet reported as stale. Small follow-up.
- The `rust-cache` step in CI still says `workspaces: ./src-tauri -> target`
  (pre-existing; the real target dir is the workspace root's). Harmless but
  worth correcting to `. -> target` when someone touches CI.
- `command_class.rs` stayed in `src-tauri` on purpose: its test parses
  `generate_handler!` out of `lib.rs`. It goes wherever the
  `tabtivity_commands!` macro goes (P2).

### Open for the P1 reviewer — user decisions (2026-10-03)

Recorded here as the user stated them; not yet applied to
`services/command_class.rs` or the plan. The reviewer (or P2) flips the rows
and updates §3.3/§4.4:

1. **One shared Ollama per server; only the admin changes or starts models.**
   `pull_ollama_model`, `delete_ollama_model`, `pause_ollama_pull`,
   `load_ollama_model`, `stop_ollama_model` → `Admin` (the P0 review's open
   call, decided). Because Ollama auto-loads whatever a request names, user
   requests (`complete_text`, chat, embeddings) must be limited to the
   admin-allowed models — a server-side allowlist check before the request
   reaches Ollama, not a UI filter. Plan §3.3 and the §4.4 loopback inventory
   assumed a per-user `ollama serve` on 11434 and need updating.
2. **`list_recent_downloads` → `Client`**: it means the client device's own
   downloads, never the server's.
3. **Only the admin installs, updates or removes agent CLIs.** `install_agent`,
   `install_agent_remote*`, `install_vibe`, and the CLI update/uninstall
   commands → `Admin`. A CLI's self-updater must not install per user on a
   server (the server-wide install root of §5.1 is admin-owned); the
   `claude_native_updater`-style flows need a server-mode guard.

### Gates (worktree, 2026-10-03, at the final commit)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + both bundles) |
| `npm test -- --reporter=dot` (alone) | **691 files, 7045 tests, all pass** at `f1f8a761`. **Not green between `f3477d51` and `be19e3f5`**: four files read `brand.rs`/`web_safety.rs` by their old path (ENOENT); `f1f8a761` repoints them. Run `npm test` after every backend file move, not only at the end — the lesson of this section. |
| `cargo test -q` (src-tauri) | 3155 lib (2 ignored) + 168 integration, all pass; `codex_bind::a_watched_tree_is_walked_only_after_a_change` failed once while a second test binary ran beside it, 3/3 alone |
| `cargo test -q` (src-core) | 97 passed |
| `npm run lint` | 0 errors, 31 warnings — the same pre-existing ones P0 listed, none in P1 files |
| `cargo clippy --all-targets -- -D warnings` | clean for both crates |
| `scripts/brand-check.sh` | green (48 entries; `src-core/src/brand.rs` is the brand module now) |
| `scripts/privacy-check.sh` | green on every commit (pre-commit hook) |
| `git diff --check` | clean |

The frontend gates were run at the end rather than per commit; every
Rust gate ran per commit (`cargo check --all-targets` and clippy on each, the
module tests per batch, the full lib suite three times). Remaining P1 work for
whoever continues: `fs.rs`'s 17 `State` params (leave the five binary-frame
commands), the core halves of `apps.rs` and `browser.rs`, and the three class
flips under *Open for the P1 reviewer*.

## P1 review

*Written 2026-10-03 by the P1 reviewer. Range reviewed `a2f9f7f5..71751236`
(33 commits); fixes and decisions in the commits listed below; this section the
commit after them. Nothing run live.*

### What was checked

- **Behaviour preservation on the desktop**, by reading the diffs of
  `terminal/mod.rs`, the seven services, `commands/{terminal, projects, sync,
  remote, git_peer, mobile_control, root_mcp, agents, copilot, ollama, mail}.rs`
  in full and the other 15 converted command files hunk by hunk. Every `app.emit`
  became `ctx.emit` (Tauri `emit` = `EventTarget::Any`, and `TauriEvents::emit_json`
  is `emit_str` to the same target); event names and payload types are unchanged
  (the sink serializes the same `Serialize` value once; `json!` payloads are the
  same objects). The two targeted emits kept their target: `complete_text` went
  from `window.emit_to(window.label(), …)` to `emit_to_caller` → `emit_str_to(<label>)`,
  the mobile bridge from `emit_to("main", …)` to `emit_json_to(ClientId::main())`.
  `Ctx`'s caller is the calling **webview's** label; the old `Window` arg was the
  **window's**. They are the same string here: every webview the app builds is a
  `WebviewWindowBuilder` (browser.rs too, no `unstable` multi-webview), so
  `pty_set_visible`'s viewer identity and `copilot`'s editor key are unchanged.
- **Startup order.** Config windows are built and `setup` runs before Tauri's
  event loop processes any IPC (`tauri-2.11.3/src/app.rs:2525-2531`), so no command
  can extract `Ctx` before `tauri_host::install` has managed the `CoreCtx`. Every
  `app_core::rt::spawn` caller in `lib.rs::run` (`net_usage`, `usage_stats`,
  `start_host_on_launch`, `root_mcp`, `brand_migration::sweep_at_launch`) sits in
  `setup` after `install`, so nothing lands on the fallback runtime; `block_on`
  callers (`root_mcp::stop_for_exit`, `copilot_auth`, `AgentMail`) run on plain or
  blocking-pool threads as before. The `--mobile-host` sidecar path
  (`main.rs`, `mobile_control/host.rs`, `HeadlessSpawner`) is untouched by the
  range and links nothing that now needs a `CoreCtx`.
- **State sharing.** Every type `core_state` manages is an `Arc<…>` or wraps one
  (`UsageWatchState`'s two fields, `MobileDesktopState.pending`), so Tauri's
  `State<T>` and `ctx.get::<T>()` see one instance; `core_state_types_are_distinct`
  covers the type keying. No lock is held across an `await` that was not before
  (`ctx.get` returns a borrow of the owned context, like `State<'_, T>` did).
- **The guard test** (`converted_command_files_stay_tauri_free`): checked that
  `use tauri::State;`, `tauri::Window` in a signature and a `::tauri::` path all
  trip it, that `tauri_host`, `src-tauri` in strings and `//` comments do not.
  The P0 completeness test is unchanged and still parses `lib.rs`'s handler list.
- **Build/CI plumbing**: `build.rs` includes the brand module by its new path;
  `scripts/{brand-check,brand-flip,lib/brand,rename-codemods/prose-pass}.sh`
  follow it; CI tests and lints `src-core` on all three OSes; `package-dev.sh`
  builds from a detached worktree of the whole tree (so `src-core/` is in a frozen
  build); `Cargo.lock` carries `app-core`.
- **Windows/macOS**: `cargo check --target x86_64-pc-windows-msvc` (the RC/lib
  shims of `docs`/memory) on the range's tip, then on the fixes.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **high** (Windows/macOS build) | `src-core/src/services/mod.rs` declared `pub mod fence_scope;` unconditionally; in `src-tauri` it was `#[cfg(target_os = "linux")]`. The module uses `libc`, `PermissionsExt::mode` and `CommandExt::exec`, so `app-core` failed to compile for `x86_64-pc-windows-msvc` (14 errors) and would for macOS — CI's `test-windows`/`test-macos` jobs red. | fixed ``41aff999``: gated like the desktop's re-export |
| 2 | **high** (Windows build) | `commands/mobile_control.rs`, the `#[cfg(windows)]` arm of `start_desktop_bridge`: the conversion left `let app = ctx.clone();` unused and moved `ctx` into the per-connection task inside the accept loop (E0382 on the second iteration). The `#[cfg(not(any(unix, windows)))]` stub still named the removed `AppHandle` import. | fixed ``9f644149`` |
| 3 | medium (tooling) | `scripts/backend-stale.sh` scanned only `src-tauri/`; an edit under `src-core/`, or to the root `Cargo.toml`/`Cargo.lock` (which the workspace moved up), was a backend edit the window could not pick up and the script called current. | fixed `add3f1c0` |
| 4 | low (CI) | `rust-cache`'s `workspaces: ./src-tauri -> target` named a target dir that does not exist (the workspace root's `target/` is the real one, and so is `Cargo.lock`), so the cache never hit. Pre-existing, flagged by the P1 handoff. | fixed `b183fb3a`: `. -> target` |

No behaviour change was found in the converted desktop paths. Noted, not
changed: `complete_text` used to turn an `emit_to` error into the completion's
`Err`; the sink is best-effort by contract, so a failed delivery now ends the
stream silently — Tauri's `emit_to` only fails on serialization, which a
`String` payload cannot. `handle_desktop_stream` likewise answers "unavailable"
only when serialization fails (the one thing that could fail before, too).

### The three user decisions (2026-10-03), applied in `b4fab29e`

| Decision | Rows flipped | Where written |
|---|---|---|
| One shared Ollama per server; only the admin changes or starts models | `pull_ollama_model`, `pause_ollama_pull`, `delete_ollama_pull`, `delete_ollama_model`, `delete_partial_blob`, `load_ollama_model`, `stop_ollama_model` → `admin`; **also `ensure_ollama_running`** (its fallback is a user-level `ollama serve`, which on a server would take the shared port with that user's own store — the reviewer's extension of "start models", flagged in the report). `clear_pending_ollama_pull` (a record in the caller's own state) and the read-only `list_*`/`ollama_*_status` rows stay `core`. The admin-allowed model list for completion/chat/local-model tabs is written into §3.3 and P2 of §10, not built. | plan §3.3 (table rows + decided block), §4.4 (one shared loopback listener, its residual), §10 P2/P3; `command_class.rs` module doc |
| `list_recent_downloads` is the client device's | → `client` | §3.3 |
| Only the admin installs, updates or removes agent CLIs | `install_agent`, `install_agent_remote`, `install_agent_remote_command`, `update_agent`, `uninstall_agent`, `install_vibe` → `admin`. `check_agent_updates`, `agent_versions`, `agent_is_installed`, `dismiss_agent_version` (reads and a per-user dismissal) and `ensure_vibe_ollama_model` (the user's own `~/.vibe` alias; allowlist-bound later) stay `core`. | §3.3, §5.1 (per-user install root gone in server mode; self-updaters switched off per home; remote installs are the admin's), §10 P3 |

Counts: 683 commands → **521 `core`, 85 `client`, 68 `admin`, 9 `off`** (were
536 / 84 / 54 / 9). `the_examples_of_the_plan_hold` and the completeness tests
pass; the P0 section's counts carry the new numbers.

### Gates (worktree, 2026-10-03, at ``9f644149``, run alone in sequence)

| Gate | Result |
|---|---|
| `cargo check --target x86_64-pc-windows-msvc` (src-tauri, pulls in src-core) | green (36 s incremental; 5 pre-existing warnings in files the range did not touch: `home_io.rs`, `agent_auth.rs`, `copilot/process.rs`, `headless.rs`). Red before finding 1 (14 errors in `app-core`). |
| `npm run build` | green (tsc + both bundles) |
| `npm test -- --reporter=dot` | **691 files, 7045 tests, all pass** (105 s) |
| `cargo test -q` (src-tauri) | 3155 lib (2 ignored) + 168 integration = 3323 passed, 0 failed, 14 binaries |
| `cargo test -q` (src-core) | 97 passed |
| `npm run lint` | 0 errors, 31 warnings — the same pre-existing ones P0/P1 listed (via `rtk proxy`; the RTK wrapper garbles eslint's output) |
| `cargo clippy --all-targets -- -D warnings` (src-tauri) | clean |
| `cargo clippy --all-targets -- -D warnings` (src-core) | clean |
| `scripts/brand-check.sh` | green (48 entries) |
| `scripts/privacy-check.sh` | green, and in the pre-commit hook on every commit |
| `git diff --check` | clean |

### Left for P2

- The handoff's own P1 list (`fs.rs`'s 17 `State` params, the core halves of
  `apps.rs`/`browser.rs`) stands.
- `switch_project_runtime` (P0 review) is still a mixed body.
- When a non-`WebviewWindow` webview ever invokes a command, `Ctx` should take
  `webview.window().label()` to keep the `Window` semantics; today the two
  labels coincide everywhere.

## P2 (single-user server, "my box, thin clients")

*Written 2026-10-03 by the P2 agent. Base `b2eae3d1` (P0, P1 part 1 and their
reviews). Nothing run live — AGENTS.md forbids starting the app or the
sidecar against the user's state dir; the live checks are listed below for
the user. Rationale, as built: [`context/web_client.md`](context/web_client.md).*

### Commits

| Commit | Content |
|---|---|
| `5cd3dfe3` | The generated `core` dispatcher: `build.rs` (`syn`) emits one JSON-args wrapper per Tauri-free `#[tauri::command]` into `OUT_DIR/core_dispatch.rs`; `services::core_dispatch` (class check → model allowlist → wrapper; `capabilities`), `services::model_allowlist`, `Settings.ollama_allowed_models`. |
| `1f7d32fb` | `commands/fs.rs` → `Ctx` (15 commands, 2 helpers); `read_file_bytes_for` / `write_file_bytes_for` for other hosts; `save_pending_screenshot` passes `Ctx` on. |
| `a084b436` | `mobile_control::web_client`: `/desktop/*` bundle serving, token login, the socket, `WebEvents` as the sink, resume/grace, binary frames, the user-content origin; `lib.rs::Singletons` + `standalone_core_state`; `MobileHostSettings.browser_client`; `mobile_browser_client_link`; brand names `DESKTOP_SESSION_COOKIE`, `DESKTOP_PROTOCOL`; dev-dep `tokio-tungstenite`. |
| `8b6f9d1e` | `src/main-web.tsx`, `lib/transport/{wsClient,wsInternals,clientAdapters,dialogAdapter,installWeb,linkState,commandClasses}.ts`, `web/WebShell.tsx`, `components/common/ServerFilePicker.tsx`, `commands::fs::list_dir_all`, `vite.web.config.ts`, `npm run web:bundle` (in `npm run build`), `command_class::command_classes_ts` + its currency test, `WebTransport.test.ts`. |
| `bbddfbba` | `lib/platform.ts`: `HOST_OS`/`IS_HOST_*` beside the client flags; the 31-file audit (host-side uses moved). |
| `80a3702f` | Settings → Mobile → Browser access (toggle + sign-in link + copy); Recent Downloads hidden in the browser. |
| `fd348bd0` | `services::pick_grants`; the five mail `*_grant` siblings; `desktop_file_grant`; `lib/mail.ts` takes the grant path in the browser. |
| `b1d126d9` | `switch_project_runtime` split: `services::project_runtime::switch_session` + core command `switch_project_session`; the shim answers the client command with it. |
| `ddfdea27` | `terminalBus` offset catch-up after a reconnect; third-party checklist row for the shim; map rows. |
| the commit after | this section, the plan's P2 bullets, TODO #2341–#2346 (+ a note on #2339), `docs/context/web_client.md`, its AGENTS.md entry. |

### Design (as built; the rationale per decision is in `context/web_client.md`)

- **Dispatcher.** `build.rs` → `OUT_DIR/core_dispatch.rs`: `handler(cmd) -> Option<Handler>`, `NOT_DISPATCHABLE: [(name, reason)]`, `dispatchable_names()`. Wrappers read arguments with `arg(&args, "camelKey", cmd)` and let the call infer the type; sync bodies run on the blocking pool; `Result<T, E>` errors are serialized like Tauri's `InvokeError`. `core_dispatch::refusal(cmd, role)` → `Unknown | Client | Admin | Off{reason} | Unsupported{reason}`, checked **before** arguments; `dispatch` then runs `model_allowlist::check` and the wrapper. `capabilities(role, protocol)` is one row per `command_class` row (`name, class, served, refusal?`) plus `hostOs` and `role`. `KNOWN_GAPS` (in the module's tests) names every `core` row with no wrapper: the two raw-body commands, the five mail dialogs, `pdf_clip_get/set`, `run_script_detached`.
- **Allowlist.** `MODEL_ARG` lists `(command, model argument)`; `check` reads `Settings.ollama_allowed_models`, or asks `/api/tags` when unset ("what the admin pulled is allowed"); `llama3` matches `llama3:latest`. Refusal `{code:"model-not-allowed", model}`. Desktop never calls it.
- **Sidecar as a host.** `host::run` installs `app_core::rt`, the crypto provider, builds `standalone_core_state()` (fresh `Singletons`, the same list `lib.rs` manages for Tauri — `pick_grants` is new in both) under a `CoreCtx::system` whose sink is `WebEvents`; `kill_all` on its PTYs at a clean stop. `HostState.web` carries it; the host router merges `web_client::routes` after `with_state`, so the middleware covers both; `security_headers` gives `/desktop*` the desktop's CSP plus `ws://<host>` and the shell's inline-script hashes (`INLINE_SCRIPT_HASHES`, an internal header `serve_bundle` sets and the middleware strips).
- **Socket.** `web-<n>` per connection, `Caller::Client(id)`, `Role::Admin`. Text frames `call`/`ret`/`sub`/`unsub`/`event`/`emit`/`hello`; binary `[kind][u32 id][payload]` (`KIND_CALL`=1 in, `KIND_RET`=2 out). Per-client bounded event queue (512) — full drops the event (counted, logged at detach); answers on an unbounded channel bounded by `MAX_CALLS_IN_FLIGHT`=256 permits. WS ping every 20 s, two unanswered → close; the session is `touch`ed on each tick. On close the client's PTY set is parked; `?resume=<id>` within 90 s adopts it, else `route_drop_window_views` + the PTYs are taken and torn down. Transport-level commands: `server_capabilities`, `desktop_file_ticket {path, projectId?, download?} → {url}`, `desktop_file_grant {path} → {grant}`, and `read_file_bytes` (binary answer). `write_file_bytes` arrives as a raw call with Tauri's two headers (percent-decoded).
- **Content origin.** `content_routes` on `port+1` (`content_port_for`), `/content/{ticket}`, `CSP: sandbox; default-src 'none'`, nosniff, `attachment` for active types or `download`, `inline` otherwise; bytes through `fs::read_file_bytes_for` (same confinement as the viewer's read). Bind failure is logged, not fatal.
- **Login.** `web_client::login_token(control_dir)` mints/reads `<control_dir>/web-client.token` (0600); `GET /desktop/login?token=` → `WebSessions::login` → cookie `<slug>_desktop_session; HttpOnly; SameSite=Strict; Path=/` → 303 `/desktop/`. Unauthenticated `/desktop/` → a plain server page telling the user where the link is; hashed `assets/*` are served without a session. Sidecar start prints the bundle dir and the token file path (never the token).
- **Bundle.** `bundle_dir`: `<ENV_PREFIX>WEB_DIST` → `dev_build::SOURCE_ROOT/web-dist` → `<control_dir>/web-dist`; none → a "not built" page. `vite.web.config.ts`: the same `index.html`, `transformIndexHtml` (`order: "pre"`) swaps the entry to `/src/main-web.tsx`, `base: /desktop/`, `outDir: web-dist` (16 MB, gitignored, built by `npm run build`).
- **Frontend.** `installWebTransport()` (before any app module): `markServerClient`, `WsClient` on `ws(s)://<host>/api/v1/desktop/ws`, `installWsInternals`, `pausePollersWhileDown` (wraps `window.setInterval`: callbacks skipped while the link is down). `main-web.tsx` awaits `whenReady()`, stores `hostOs` on `window.__APP_HOST_OS__`, mounts `WebShell` (banner + dialog host) into its own root, then `hardenPrototype()` and `import("./bootstrap")`. The shim routes `plugin:event|*` through a local callback table with refcounted `sub`/`unsub`; `plugin:dialog|open/save` → `dialogAdapter` (the `ServerFilePicker`), `|message` → the pressed button's label as plugin-dialog 2.7 expects; `plugin:notification|*` → the Web Notifications API; `plugin:drag|start_drag` → downloads via tickets; `plugin:window|*` / `plugin:webview|*` → `adaptWindowCommand` (one page: `get_all_windows` = `["main"]`, viewport geometry, `set_zoom` → root `zoom`); everything else by `COMMAND_CLASSES` (generated rows; a credential-looking key with a colon would trip the privacy check, hence rows). `clientAdapters.ts` answers a short list of `client` commands in the browser (`copy_text_to_clipboard`, `open_external_url`, `open_file` → ticket tab, `switch_project_runtime` → `switch_project_session`, `list_recent_downloads` → `[]`, the detached/window no-ops); the rest reject `{code:"client", command}`.
- **`HOST_OS`.** `lib/platform.ts`: `CLIENT_OS` = `PLATFORM` (unchanged semantics for every existing import); `HOST_OS` from the window global, else the client's. Moved to the host flags: `paths.ts` (`sepFor`), `installCommand.ts`, `ProjectDialog`/`ProjectPill`/`FileViewerPane`/`SettingsPanel` install shells and commands, `CenterPanel`/`projects.ts`/`agentClearUndo`/`closeRemoteTab` (tmux), `useRemoteSession`/`useRemoteReconnect` (manual login mode), `TerminalSignInToggle`, `MobileSettings` (its own install tab and the Windows note), `LocalModelsPage`, `AgentsPage`/`SettingsSubPanels` (`NODE_INSTALL`), `FileTree` (`shellRunnerFor`). Left with the client: keys/modifiers, window controls, drag platform, window move, fullscreen, the header's `is-mac`, wheel binding, shortcut labels, the Super-key probe, `terminalSelection`'s EOL (a copy to the client's clipboard), the presenter.
- **Mail file commands.** `commands::mail`'s rule 2 (no path parameter; `no_command_takes_a_path`) stands: the browser's picker returns a path, `desktop_file_grant` mints a five-minute single-use grant (`services::pick_grants`, managed by both hosts, minted only by the transport), and `mail_pgp_import_grant`, `mail_contacts_import_grant`, `mail_contacts_export_grant`, `mail_attach_grants`, `mail_attachment_save_grant` redeem it. The five dialog commands are unchanged and stay `core` + undispatchable (hidden via capabilities).

### Done / deferred

Done: every P2 bullet of §10 (struck in the plan with shas). The user's three decisions: Ollama model management is admin-only *and* user requests are allowlisted server-side; Recent Downloads are the client's (hidden in the browser, `list_recent_downloads` answers `[]` locally); CLI installs are admin-only (served to P2's one admin user; refused for `Role::User`, which nothing creates yet). `switch_project_runtime` is split.

Deferred (TODO group Z): **#2341** CSP + §11 security review before anything beyond localhost; **#2342** popout windows in the browser (`?popout=`); **#2343** browser alternatives for Ctrl+T/W/N; **#2344** `pdf_clip_*`, `run_script_detached`, `browser.rs`'s core half; **#2345** per-client terminal routing in the sink (today each chunk is also serialized under `terminal-output:web-n` and dropped unsubscribed); **#2346** a stale-bundle notice. **#2339** (root MCP in the sidecar) was looked at and *not* done: `commands::root_mcp::start` sweeps the review sandboxes first, so a second listener beside a running window would sweep the window's live ones — agents a browser starts get no `tabtivity-*` MCP tools until the listener moves.

### Live checks for the user (localhost only)

Prerequisites: Mobile enabled with a verified Tailscale Serve origin (the sidecar still requires it), the frozen dev build at or after the docs commit, `npm run web:bundle` run in the checkout the dev build was packaged from (or set `TABTIVITY_WEB_DIST` to a built `web-dist/`).

1. Settings → Mobile → **Browser access** on; restart the Mobile host (Apply / Start host). `journalctl --user -u tabtivity-mobile-host -n 20` shows `desktop client: serving <dir> at http://127.0.0.1:<port>/desktop/`.
2. **Show sign-in link** → Copy → paste into a browser on this machine. Expect a redirect to `/desktop/` and the desktop app rendering; the `tabtivity_desktop_session` cookie is set. Opening `http://127.0.0.1:<port>/desktop/` in a private window shows the plain "Sign in" page instead.
3. From another device on the tailnet, `https://<tailnet-host>/desktop/` must be a 404 (and the phone PWA unaffected).
4. In the browser: open a project, open a shell tab, type — output appears; `tmux ls` on the box shows a `tabtivity-<project>--shell-…` session with two clients when the desktop window has the same tab open. Start a Claude tab; the agent runs (no `tabtivity-*` MCP tools yet, #2339).
5. Open the same project in a second browser tab: both show the same tab set; rename a tab in one, the other follows within a patch; each has its own terminal size (*since #2347 — see § #2347 per-client PTYs for the full steps; before it this failed by construction*). Close one tab page: within 90 s `tmux list-clients` drops one client; the session stays.
6. Kill the link (toggle Wi-Fi, or `kill -STOP` the sidecar for 10 s): the banner "Connection to Tabtivity lost — reconnecting…" shows, the pills stop polling (no error toasts), and on return the terminal catches up from where it stopped (type `seq 1 2000` before the pause).
7. Phone: with the laptop lid closed (window gone, sidecar up with "Keep running when closed"), continue the agent from the phone; reopen the browser: both views identical (the H3 check, now with the browser as the second view).
8. Files: in a viewer, the browser's "open outside" opens `http://127.0.0.1:<port+1>/content/…` in a new tab; an HTML file downloads instead of rendering. Mail → attach a file: the server-side picker appears, the attachment stages. Mail → contacts export: the picker's save mode writes where chosen.
9. Latency: Ctrl+Alt+P (dev perf monitor) in the browser; `pty_write` invokes should sit under 50 ms on loopback.
10. Local model: with `ollama_allowed_models` unset, a completion with an installed model works; add `"ollama_allowed_models": ["nope"]` to `settings.json` and the same completion is refused with `model-not-allowed`.

### Gotchas for P3

- `core_dispatch` wrappers call `crate::commands::<module>::<fn>(Ctx(ctx.clone()), …)`; when P3 moves command bodies into the core crate the generator's `crate::commands::` prefix and `Ctx` newtype must follow (`build.rs::wrapper_source`). The generator parses only top-level fns with `#[tauri::command]`; a command behind `#[cfg]` keeps the attribute on its arm.
- `KNOWN_GAPS` in `core_dispatch::tests` must shrink as files convert — the test fails the other way too ("no longer gaps").
- `commandClasses.ts` is regenerated by `UPDATE_COMMAND_CLASSES=1 cargo test … the_generated_command_classes_ts_is_current`; a class table edit without it fails the test. Rows, not object keys (privacy check).
- `WebEvents` keys subscriptions by exact event name; the terminal router's `<event>:<window>` copies for `web-n` are wasted serialization (#2345).
- `web_client::tests::the_socket_signs_in_calls_and_subscribes` needs the rustls provider installed (it does so itself); `reqwest` is `rustls-no-provider`.
- `Role::Admin` is hard-wired in `serve_socket`; the gateway (P3) decides it per account and passes it in.
- The content origin is `port+1`; nothing checks that port is free before the sidecar binds — a collision is a journal line and "open outside" 404s.
- `vite.web.config.ts` duplicates the pdfjs alias of `vite.config.ts` (two lines); a change there goes here too.
- The privacy check flags `password[[:space:]]*[:=]` and tailnet-looking hostnames in staged text — use `desk.example.ts.net` in tests and rows/tuples for generated maps.
- `tests/project_tree_intent.rs` and `no_command_takes_a_path` are the two source-scanning tests this phase bumped into; both are deliberate.

### Gates (worktree, 2026-10-03, at `ddfdea27`, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles; web bundle 17 s) |
| `npm test -- --reporter=dot` | **693 files, 7060 tests, all pass** (was 691 / 7045) |
| `cargo test -q --no-fail-fast` (src-tauri) | 3182 lib (2 ignored) + 168 integration = **3350 passed**, 0 failed |
| `cargo test -q` (src-core) | 97 passed |
| `npm run lint` | 0 errors, **31 warnings — the same pre-existing 18 files**, none of this phase's |
| `cargo clippy --all-targets -- -D warnings` | clean, both crates |
| `cargo check --target x86_64-pc-windows-msvc` (with the two shims of `project_windows_build`) | green; the same 5 pre-existing warnings P1 listed |
| `scripts/brand-check.sh` | green (48 entries) |
| `scripts/privacy-check.sh` | green on every commit (pre-commit hook; three false positives fixed on the way: a tailnet-looking test host, generated object keys ending in a credential word followed by a colon, and a comment naming the pattern) |
| `git diff --check b2eae3d1 HEAD` | clean |
| `npm run mobile:bundle` | not needed — `mobile-web/` untouched (`npm run build` rebuilt it anyway) |

## P2 review

*Reviewer, 2026-10-03, on branch `hosted` over `b2eae3d1..c99f0b2e` (the 11
P2 commits). Nothing run live; no sidecar started against a real state dir or
port (the socket test binds an ephemeral loopback port with a temp control
dir). Security first — this is a new network surface.*

### What was checked

- **Authn/authz of the browser surface** (`web_client.rs`, `host.rs`): every
  `/desktop*` route and the content origin 404 unless `Host` is a loopback
  literal on the exact expected port (`127.0.0.1`/`localhost`/`[::1]`; the
  listeners are IPv4-only, so `[::1]` is dead letter, not a hole); the
  socket additionally requires `Origin` present and byte-equal to
  `http://` + `Host` (so `null`, a missing Origin, another loopback port and
  a different loopback spelling are all refused — this is what stops CSWSH,
  since `SameSite=Strict` does not help between `127.0.0.1:9999` and
  `127.0.0.1:8742`, which are the same site). Tailscale Serve preserves the
  inbound `Host` (tailnet FQDN), so through it the routes do not exist; the
  socket test covers the `desk.example.ts.net` 404. Token compare is
  `subtle::ct_eq` after a length check; ten failures a minute lock the
  login route. Cookie: `HttpOnly; SameSite=Strict; Path=/; Max-Age`, no
  `Secure` (plain http on loopback, by design, #2341 for https). The phone's
  `__Host-…_session` and this cookie are read by disjoint routes.
- **Dispatcher**: `core_dispatch::refusal` runs before `arg()` touches the
  frame (`a_refused_call_never_reaches_a_body`); `Client`/`Off` refused for
  everyone, `Admin` for `Role::User`; the generated wrappers read camelCase
  keys with Tauri's wording, missing keys deserialize as `null` (so
  `Option` = `None`), extra keys are ignored like Tauri. The model allowlist
  covers every `core` command that forwards a caller-named model to Ollama
  (`complete_text`, `prepare_local_agent`, `prepare_local_launch`,
  `ensure_vibe_ollama_model`; `load/pull/stop/delete_ollama_model` are
  `admin`; `mail_ai_*` and the root MCP take the model from settings, which
  the browser cannot write — `save_settings` is `off`).
- **`mobile_control` invariant**: the phone routes and their store are
  untouched; the browser surface is a different prefix, cookie and auth, as
  plan §4.3 allows (raw ids of the user's own projects, this user only).
- **File access**: `read_file_bytes`/`write_file_bytes`/`/content/{ticket}`
  all go through `fs::read_file_bytes_for`/`write_file_bytes_for` (the IPC
  shapes' confinement; the socket test shows an outside-root write refused).
  Tickets are 32 random bytes, 5 min, 256 at most; content answers carry
  `CSP: sandbox; default-src 'none'`, `nosniff`, `no-store`, and HTML/SVG/
  XML/JS go as `attachment`. Bundle paths reject `..`, empty parts and
  backslashes. `list_dir_all` and `desktop_file_grant` are deliberately
  unconfined (OS-dialog parity for the admin; see P3 notes below).
- **Resource limits**: per-client event queue of 512 (shed + counted),
  answers bounded by 256 in-flight permits, frames capped at 256 MB + 64 KB,
  two unanswered pings close, the session is re-checked every 20 s;
  `host::run` runs `kill_all` on the sidecar's registry at a clean stop.
- **Desktop unchanged when off**: `browser_client` unset → every
  `/desktop*` route is a 404 inside the existing router, and the content
  listener is never bound; `build.rs` codegen adds ~0.1 s (`syn` over
  `src/commands/*.rs`) and the Windows `cargo check` is green.
- Code quality, i18n keys in all five dictionaries, the two UntestedTag
  rows, file-map rows, TODO #2341–#2346.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **High** (data loss: a live terminal killed) | A parked client's PTY set is keyed by PTY id = tab id, shared by every page. A reloaded page (new client) or a sibling page re-spawns the same ids; 90 s later `reap_if_still_parked` of the old client took them from the registry and tore down the live page's PTYs. | **Fixed** `d3a6ee23`: a successful `pty_spawn` moves the id to the spawning client, out of every parked and other live set (`WebClientState::note_spawned`); state-level test. |
| 2 | **Medium** (promise broken: "a page that lost its link keeps its PTYs") | A page whose link died without a close frame reconnects with `?resume=` before the server noticed; the id was still "connected", so the page got a fresh id and its PTYs stayed with the stale one, reaped later. | **Fixed** `d3a6ee23`: a resume of a live id takes it over (per-connection generation; the stale loop ends when its link is replaced and neither detaches the new link nor parks anything). Socket test: a second connection resuming `web-1` while the first is open gets `web-1`, the first is closed by the server. |
| 3 | Low (docs) | A comment block in `terminalBus.ts` sat after a `return` inside `sliceBeyond`. | **Fixed** `d3a6ee23`. |
| 4 | **Medium** (design gap, plan §3.5 "terminal size is per client") | A PTY id is the tab id: a second page's `pty_spawn` of an open tab goes through `PtyRegistry::insert`, which kills the first page's attach client and replaces it; both pages then share one PTY and `pty_resize` fights. The P2 handoff's live check 5 ("each has its own terminal size") and the plan bullet claiming per-client size were wrong. | **Open — #2347**; plan bullet corrected. Needs per-client PTY ids in router and registry, not a review-size change. |
| 5 | Low (UX) | A session that idled out (or hit `SESSION_MAX`) makes the socket upgrade 401; `WsClient` cannot see the status and retries forever under "reconnecting…". | **Open — #2348**. |
| 6 | Design (P3) | `Role::Admin` is hard-wired for any cookie holder: everything the box owner can do (CLI installs, `mobile_host_apply`, `mobile_browser_client_link` = the token itself, model pulls/deletes, containers, VPN). Acceptable for P2 by the trust argument (loopback + `0600` token = the admin socket's trust), not beyond. | Open by design; P3's gateway must pass the role in. |
| 7 | Design (P3) | The login token is long-lived, never rotated, and travels in a URL (browser history); there is no logout route. | Open by design (same trust as the control dir). For P3: single-use or short-lived login tokens, a logout/rotate command. |
| 8 | Design (P3) | `read_file_bytes`, `desktop_file_ticket` and `desktop_file_grant` are answered by the transport before `core_dispatch::refusal`, and `list_dir_all` is `core` and unconfined. Fine for one admin; a `Role::User` must not get the whole filesystem. | Open: before P3 serves users, route the transport commands through the class check and confine (or reclass) `list_dir_all`/grants. |
| 9 | Low (risk, live) | `CSP: sandbox` on an inline PDF: Chromium disables plugins in sandboxed documents, so "open outside" of a PDF may download or show blank instead of rendering. | Watch in live check 8; if so, serve PDFs without `sandbox` (they are not active content) or always as `attachment`. |
| 10 | Info | Browser pages subscribe to the plain `terminal-output` name, so every page receives every PTY's chunks in the sidecar (filtered by id client-side); the `:web-n` copies are wasted. | Already #2345. |
| 11 | Info | `MAX_INBOUND_FRAME` (256 MB) × 256 permits bounds memory only in theory; one user, loopback. | Note for P3 limits. |

Not found: path traversal in the bundle or content routes; a way to reach
the dispatcher without the cookie; a missing Origin case; a phone-route
change; a non-constant-time compare; a new listener or port with Browser
access off.

### Gates (worktree, 2026-10-03, at `d3a6ee23` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles) |
| `npm test -- --reporter=dot` | **693 files, 7060 tests, all pass** |
| `cargo test -q --no-fail-fast` (src-tauri) | 3183 lib (2 ignored) + 168 integration = **3351 passed**, 0 failed (+1: the ownership test) |
| `cargo test -q` (src-core) | 97 passed |
| `npm run lint` | 0 errors, 31 warnings — the same pre-existing ones, none new |
| `cargo clippy --all-targets -- -D warnings` | clean, both crates |
| `cargo check --target x86_64-pc-windows-msvc` | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (48 entries) |
| `scripts/privacy-check.sh` | green (pre-commit on each commit; range form over `c99f0b2e..HEAD`) |
| `git diff --check b2eae3d1 HEAD` | clean |

## P3 (partial)

*Written 2026-10-03 by the P3 continuation agent (the first P3 agent stopped
at its usage limit after two commits and left the gateway crate half-made;
this agent finished it). Base `df55687c` (P2 + review). Nothing run on a real
server and nothing run as root: every root or multi-uid step is code plus
generated units, `--dry-run` plans and unprivileged tests. Rationale, as
built: [`context/server_gateway.md`](context/server_gateway.md).*

### Commits

| Commit | Content |
|---|---|
| `cf02b197` | (first P3 agent) P2 review items 6–8: the session's role drives hello/capabilities/calls; transport commands pass the class check; a user's `list_dir_all`/tickets/grants confined; single-use HMAC sign-in links, rotate, logout. |
| `3e01a6f7` | (first P3 agent) `services::server` (server mode from the unit's env, gateway headers, `tmux -L <slug>`, CLI root); `host::run_with(config, Listen)`; `tabtivity-serverd` serving the whole sidecar on a `0660` peer-gated unix socket; device-key browser sessions behind the gateway; invites; `PR_SET_DUMPABLE=0`. |
| `53d70ef5` | `src-gateway/` (package `app-gateway`): the gateway (`server.rs`, `proxy.rs`, `db.rs`, `cookie.rs`, `audit.rs`, `policy.rs`, `statics.rs`, `config.rs`), the admin helper (`helper.rs`, `units.rs`, `prereq.rs`, `names.rs`), `wire.rs`; the first agent's uncommitted brand names (`GATEWAY_COOKIE`, `SERVER_ACCOUNT_PREFIX`) and `routed_pairing_code`; CI lint + test of the crate; `brand-check`/`brand-flip`/`backend-stale` follow it. |
| `fa351c32` | Daemon side: compiles `wire.rs`/`policy.rs` by `#[path]`; socket activation (fd 3 adopted, never removed); content tickets `/content/<user>/<ticket>`; Ollama allowlist from the gateway's policy on a server; feature switches (admin policy ∧ `Settings.disabled_features`) → `Refusal::FeatureOff`, phone routes 403, alarms pause; `serverd --write-invite/--revoke-device/--install-cli`; `agent_install` root = `SERVER_CLI_ROOT` when set. |
| `56a64754` | Sign-in relay: on a server only a listener of the daemon's own uid (`/proc/net/tcp{,6}`) gets the code (`callback_not_yours`). |
| `1d9cec4e` | `services::server::secrets`: §6.8 primitives (per-device ECDH wraps, recovery code, `wraps.json`, persistent keyring). |
| `e6592754` | Every daemon refuses CLI install/update/uninstall on a server with the `cli-install` helper command. |
| `3b88c63d` | `ServerSettings` (Settings → Mobile, browser behind a gateway only): own feature switches; admin policy editor (features, sharing, Ollama allowlist) over `/gateway/v1/policy`; i18n ×5, two `UntestedTag` rows, a vitest. |
| `2ba65cd2` | `scripts/server-isolation-test.sh` — the two-user exit test, run as root on the server. |
| the commit after | this section, the plan's P3 bullets, TODO #2349–#2357, `docs/context/server_gateway.md` + its AGENTS.md entry. |

### Design (short; the rest is in the context file)

- **Gateway = router, not trust root.** Pair → routed by `user:` prefix, the
  daemon checks the helper's invite; challenge/session → routed by the device
  id's owner; a `200` session gets the routing cookie
  (`__Host-<slug>_gateway`, HMAC-SHA256, 13 h, re-checked against
  `gateway.json` on every request). Client `x-gateway-*` headers and the
  routing cookie are stripped before forwarding. A daemon's device id that
  already routes elsewhere is refused (409), never remapped. WebSocket
  splices are registered per `(user, device)`; the table is re-read every
  2 s and a revoked device's splices are aborted.
- **Socket activation** replaces "the helper starts daemons": no root path
  from the gateway, no polkit rule. The gateway accepts a daemon end owned by
  the account's uid or root (a socket-activated socket reports root).
- **Units**: `<slug>-gateway.service` (hardened), `<slug>-users.slice`,
  `<slug>-users-<user>.slice` (nested by name; account names have no dash),
  `<slug>-serverd@.socket/.service`, `<slug>-tmux@.service`
  (`tmux -L <slug> -D`, `TMUX_TMPDIR=/run/<slug>/tmux/<user>`), tmpfiles,
  `/etc/<slug>/server.env`. The daemon `JoinsNamespaceOf=` tmux so both share
  one `PrivateTmp`. No `ProtectSystem`/`NoNewPrivileges` on those two (the
  fence).
- **Helper verbs**: `install`, `user-add [--admin] [--memory --tasks
  --cpu-weight]`, `user-remove`, `invite`, `role`, `device-revoke`,
  `cli-install`, `check`; each a printable `Plan`. Hard rules in the module
  doc and `helper/tests.rs`.
- **Policy** (`/var/lib/<slug>-gateway/policy.json`, `0644`): admin feature
  switches + Ollama allowlist; unreadable → fail closed.
- **Secrets**: primitives only; see TODO #2350 for the wiring.

### Done / deferred

Done: the gateway/daemon split (as two processes; the crate split is not
finished), the helper with its rules and the units, invites, per-user device
keys (the daemon's), the audit log, prerequisite checks, the CLI install root
and admin-only installs, the admin's Ollama list and feature switches (UI +
enforcement), the host-channel inventory, the sign-in relay restriction, the
§6.8 primitives, the isolation test script.

Deferred (TODO group Z §Z.3): **#2349** finish the crate split — the daemon
binary links `libgtk-3`, `libgdk-3`, `libxcb*`, `libdbus-1` (checked with
`ldd`, 66 libraries; no WebKit), so a headless server must install them;
**#2350** §6.8 wiring (ECDH key at pairing, unlock exchange, `mail_crypt`
device-released mode, sealed passwords, recovery dialog, locked push);
**#2351** idle stop vs. timers (decision); **#2352** Web Push delivery into
the gateway; **#2353** security review of gateway + helper, per-device rate
limits; **#2354** "ask your admin" in Manage CLIs; **#2355** loopback
residuals (VM egress proxy); **#2356** account admin from the browser (needs
a polkit path); **#2357** the live run. Not touched, as instructed: #2339
(root MCP in the sidecar), #2347 (per-client PTY ids — multi-user does not
strictly need it: each user has their own daemon and PTYs; it stays a
two-pages-of-one-user issue).

### Live steps for a real server (Ubuntu 24.04, two test accounts)

Run from a checkout of branch `hosted` at or after the docs commit.

1. Build: `npm ci && npm run build` (web-dist, mobile-dist);
   `cargo build --release -p tabtivity --bin tabtivity-serverd`;
   `cargo build --release -p app-gateway`. Install:
   `sudo install -D -m 0755 target/release/tabtivity-serverd target/release/tabtivity-gateway target/release/tabtivity-admin-helper -t /usr/lib/tabtivity/`;
   `sudo mkdir -p /usr/share/tabtivity && sudo cp -r web-dist mobile-dist /usr/share/tabtivity/`.
   Packages: `tmux` (≥ 3.2), `bubblewrap`, `curl`, `libgtk-3-0` (#2349).
2. Prerequisites: `/proc` with `hidepid=invisible` (fstab
   `proc /proc proc defaults,hidepid=invisible 0 0`, then
   `sudo mount -o remount,hidepid=invisible /proc` — on a machine with a
   desktop session add a `gid=` exception group for polkit/logind);
   `sudo sysctl kernel.yama.ptrace_scope=1`; on Ubuntu 24.04 either load the
   `bwrap-userns-restrict` AppArmor profile or set
   `kernel.apparmor_restrict_unprivileged_userns=0`.
3. `sudo /usr/lib/tabtivity/tabtivity-admin-helper --dry-run install --origin https://HOST.TAILNET.ts.net --content-origin https://HOST.TAILNET.ts.net:8443`,
   read the plan, then run it without `--dry-run`. Expect the `tabtivity-gw`
   and `tabtivity-cli` accounts, the `tabtivity-users` group, the units, and
   `systemctl status tabtivity-gateway` active.
4. Tailscale Serve: `sudo tailscale serve --bg --https=443 http://127.0.0.1:8740`
   and `sudo tailscale serve --bg --https=8443 http://127.0.0.1:8741`.
5. `sudo /usr/lib/tabtivity/tabtivity-admin-helper check` → every line `ok`
   (socket_dir may `warn` until the first boot after install).
6. `sudo …/tabtivity-admin-helper user-add alice --admin` and
   `… user-add bob` → each prints `name:12345678`. A refusal check:
   `… user-add <a sudoer>` must fail naming the group.
7. CLIs: `sudo …/tabtivity-admin-helper cli-install claude` (and `codex`);
   `ls -l /opt/tabtivity/agents` owned by `tabtivity-cli`.
8. Alice's phone: open `https://HOST.TAILNET.ts.net/`, pair with
   `alice:…`; `sudo …/tabtivity-admin-helper invite alice` for a second code;
   pair a laptop browser at `/`, then open `/desktop/` — the desktop UI.
   Same for Bob. `systemctl status tabtivity-serverd@alice` is active only
   after Alice's first request (socket activation).
9. Each user: open an agent tab, sign in through a sign-in tab from the phone
   (QA 31bk flow); the agent runs on that user's own login.
10. `sudo systemctl restart` of Alice's daemon unit (`tabtivity-serverd@` + `alice`) while Alice's
    agent runs: the agent keeps running (`tmux -L tabtivity` in
    `tabtivity-tmux@alice`), the browser reconnects.
11. Alice → Settings → Mobile → Server: switch Mail off in the policy; Bob's
    mail view refuses (`feature-off`), Bob's phone mail tab says the feature is
    off; set the allowed models to one model; Bob's completion with another
    model is refused `model-not-allowed`. Bob switches his own Calendar off;
    Alice's stays on.
12. `sudo …/tabtivity-admin-helper device-revoke bob <device id>` (ids in
    `/var/lib/tabtivity-gateway/gateway.json`): Bob's open browser tab loses
    its socket within ~2 s and its next request is unauthenticated.
13. `sudo scripts/server-isolation-test.sh alice bob` → `N passed, 0 failed`.
14. `sudo cat /var/lib/tabtivity-gateway/audit.jsonl`: pair/login/logout/
    admin rows, no IPs, no content.
15. In a fenced agent tab: `keyctl show @u` / `keyctl get_persistent @u` fail
    (EPERM).

### Gotchas for P3b / P4

- `src-gateway/src/wire.rs` and `policy.rs` are compiled into the daemon by
  `#[path]` — std/serde only, no `crate::` paths; `backend-stale.sh` watches
  them.
- The gateway table has two writers (gateway: devices; helper: accounts),
  each under `flock(gateway.lock)` with atomic writes; the helper hands the
  files back to `<slug>-gw` after writing as root. One uid ↔ one account;
  one device id ↔ one account.
- Sockets are by **user name** (`/run/<slug>/users/<user>.sock`); the first
  P3 agent's uid naming is gone.
- New services (P3b's auth-keeper, P4's hub and calendar) go into
  `units.rs`/`names.rs`, new root verbs into `helper.rs` with the same rules
  (ids from the table, no paths, no chown of a user tree, a `Plan` per verb).
  `policy.features.calendar_sharing` already exists for P4c.
- The gateway answers only its public `Host` (and the content host on the
  content listener); tests must send one.
- Privacy-check false positives met here: `<unit>@<name>.socket` reads as an
  e-mail address; a type name ending in the word secret followed by `::` matches the `secret[:=]` pattern (alias the import).
- From this fenced tab, `keyctl(KEYCTL_GET_PERSISTENT)` is EPERM — the
  keyring test records and passes; on a real server run it unfenced.

### Gates (worktree, 2026-10-03, at `2ba65cd2` + the docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles) |
| `npm test -- --reporter=dot` | **694 files, 7063 tests, all pass** (was 693 / 7060; +`ServerSettings.test.tsx`) |
| `cargo test -q --workspace --no-fail-fast` | src-tauri **3203 lib (2 ignored) + 168 integration = 3371 passed**; src-core **97**; src-gateway **48**; 0 failed |
| `npm run lint` | 0 errors, **31 warnings** — the same pre-existing ones, none new |
| `cargo clippy --all-targets -- -D warnings` | clean for src-tauri, src-core, src-gateway |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (the two shims) | green; the same 5 pre-existing warnings (`home_io.rs`, `agent_auth.rs`, `copilot/process.rs`, `headless.rs`) |
| `scripts/brand-check.sh` | green (49 entries: `src-gateway/Cargo.toml` added — the server binaries are named after the app) |
| `scripts/privacy-check.sh 3e01a6f7..HEAD` | green (and in the pre-commit hook on every commit; two false positives fixed on the way, see Gotchas) |
| `git diff --check df55687c HEAD` | clean |
| `ldd target/debug/tabtivity-serverd` | links GTK/xcb/dbus (#2349), no WebKit |

## P3 review

*Written 2026-10-03 by the P3 reviewer, on `hosted` over `df55687c..d5b08338`
(the ten P3 commits). Read as an attacker who is a legitimate user of the
same server. Nothing was run as root, on a real server, or against the
user's state: the helper and the isolation script were read and exercised
through their unprivileged seams (fake `Accounts`/`Exec`/`Probe`, a shimmed
`runuser`), the gateway and the daemon on temp sockets.*

### What was checked

- **Gateway.** Routing cookie (HMAC, expiry, names/ids charset-bound, re-checked
  against `gateway.json` on every request); `user:code` pairing (unknown
  account answers like a wrong code; the daemon checks the invite; a daemon's
  device id that routes elsewhere is 409, never remapped); challenge/session
  routed by device owner, cookie minted only on the daemon's `200`;
  `x-gateway-*` and the routing cookie stripped on every forwarded request,
  upgrades included (one `prepare` for all); `/content/<user>/<ticket>` (the
  ticket is the daemon's bearer secret, cookies stripped, charset-checked,
  only `/content/<ticket>` reaches the daemon); Host/Origin checks; statics
  path resolution; revocation closing splices; audit rows (no IPs, no
  content, no device names); missing socket → fast 502; smuggling (hyper on
  both sides re-frames; any path reaches only the cookie's own account).
- **Daemon.** Peer gate on every accept, the activation socket included
  (same listener); headers trusted only through it; role from the header
  (fails closed to `user`); policy and `disabled_features` only narrow;
  `feature-off` in `core_dispatch`, the phone's mail/calendar/todo routes and
  alarms; the sign-in relay's `/proc/net/tcp{,6}` uid filter (`SO_REUSEPORT`
  needs the same euid, so another user cannot share the port; the remaining
  window is a listener closing between read and connect).
- **Helper.** Names only (ASCII `^[a-z][a-z0-9_]{0,31}$`, no leading `-`,
  no lookalikes), re-checks at execution, `O_NOFOLLOW|O_DIRECTORY` home
  chmod, `runuser … env -i`, secrets on stdin, `--dry-run` returns before any
  write, CLI installs as `<slug>-cli`.
- **Units.** The server units are *system* units: PID 1 builds their mount
  namespace with real privileges and no user namespace, so the user-manager
  failure of `20f53490` (AppArmor's `unprivileged_userns` confining the
  unit) does not apply and `PrivateTmp=yes` stays; bwrap still needs the
  profile or the sysctl (live step 2), which `check` now really tests.
  Daemon and tmux share one `/tmp` (`JoinsNamespaceOf=`); the socket is
  `root:<slug>-gw 0660` under `0750 root:<slug>-gw`.
- **Secrets primitives.** Fresh ephemeral ECDH key and random 96-bit nonce
  per seal (no reuse), HKDF with domain separation, device id as AAD,
  128-bit recovery code, `wraps.json` `0600`, K zeroized on drop.
- **Desktop unchanged.** Server mode only from `<PREFIX>SERVER_MODE=1`; the
  Windows check is green; the browser Server panel shows the admin half
  only for `role: admin`; i18n ×5, two `UntestedTag` rows, file maps.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **medium** (role escalation) | Behind the gateway the daemon still served `/desktop/login` and honoured token sessions, which are `Admin`. The token file is in the account's own state dir, so any `user` could sign a link with it (through their own routing cookie) and get an admin session in their daemon — past the gateway's role. | fixed `a075bc24`: the login route is a 404 behind the gateway and only the device session authenticates; the daemon test signs a link with the real token file |
| 2 | **medium** (cross-user DoS) | The gateway served both listeners on a bare `TcpListener`: no cap, no header/body/idle deadline — the hole `limits.rs` closed for the P2 sidecar (whose unix listener even says "the deadlines are the gateway's"). Any tailnet peer, or any local user (loopback), could hold descriptors until every account was offline. | fixed `ca2a58ff`: the gateway compiles `limits.rs` by `#[path]` and serves through `GuardedListener` (2048 / 256); the unit gets `LimitNOFILE=8192` |
| 3 | **medium** (gateway account → root) | The helper, as root in the gateway-owned state dir, opened `gateway.lock` `O_CREAT` without `O_NOFOLLOW` (a planted symlink makes root create any empty file, e.g. `/etc/nologin`), read the table and audit log through symlinks (a FIFO hangs it), and fchowned whatever file sat at the name, hard links included. | fixed `a9951b12`: `read_regular` (`O_NOFOLLOW\|O_NONBLOCK`, regular files only), no-follow lock and audit append, chown only a single-link plain file; tests plant the links |
| 4 | **medium** (all users' CLIs) | `runuser` inherited the admin's cwd; the CLI account's installer starts there and `npm` reads `./.npmrc` (registry, scripts) — an admin running `cli-install` from a user-controlled directory would install that user's choice for everyone. | fixed `e417b8cf`: per-account commands start in the account's home (the install root for `<slug>-cli`), tested |
| 5 | **medium** (false assurance) | `check` run with `sudo` (live step 5, the isolation test) probed bwrap as root, which may always open a user namespace: it said `ok` where every user's fence fails closed. | fixed `2e22621e`: as root the probe runs via `runuser -u nobody` |
| 6 | low | A browser socket's role is fixed at its upgrade; the gateway's sweep checked only routing, so a demoted admin kept `admin` on open sockets. | fixed `e803e1c2`: a role change closes the account's live sockets (test) |
| 7 | low | `/gateway/v1/status` connected to every account's socket: under socket activation that starts each user's daemon and tmux, and it always read "up". | fixed `e803e1c2`: reports `socket: present\|missing` from the path, no connect (no UI consumer) |
| 8 | low | The activation fd 3 arrives without `FD_CLOEXEC` and was adopted as is: every `std::process` child of the daemon inherited the listener. | fixed `eef3e600` (+ test); the bind path's comment no longer claims a setgid dir |
| 9 | low | `server_policy()` returned `None` in server mode when the policy env var was missing → the user's own allowlist and every feature on. | fixed `b31e2bd2`: fails closed (test) |
| 10 | low (test validity) | `server-isolation-test.sh` passed on silence: "no such file" counted as a denial under the 0700 home, a missing socket passed both socket checks, root's probe passed on any non-`ok` answer, the tmux check aimed at the *client's* uid path, and arguments were not validated. | fixed `16f29c6e`: `expect_eacces` for paths under the home, socket existence asserted, root must see the connection dropped unanswered, `tmux -S` at B's own socket, both units' private `/tmp`, names validated |
| 11 | **medium, open** (decision) | The "never root-capable" rule checks group names only (`sudo`, `wheel`, `admin`, `root`): a per-user `sudoers` entry passes, and so do root-equivalent groups — `docker` (the plan itself: "the Docker socket is root on the host"), `lxd`/`incus-admin`, `libvirt`, `disk`. A linked member of one can read every other user's home. | open: adding the groups and a `sudo -l -U` probe is small, but it also bars the admin-role account from Docker/VMs on the server — the user's call |
| 12 | medium, open (deferred #2353) | Pair (20/min) and challenge/session (240/min) windows are server-wide and counted before the device lookup, so any tailnet peer without an account can keep every user from pairing or signing in. Behind Tailscale Serve every peer is `127.0.0.1`, so per-peer limits need per-device/per-account windows. | open: #2353 |
| 13 | low, open | Account existence leaks: a pair to a known account whose daemon is down answers 502 (vs 400), timing differs, and an unauthenticated pair attempt wakes that user's daemon by socket activation. | open: judgment (tailnet-only surface; fold into #2353) |
| 14 | low, open | `AuthStore::pair` ignores `invite.json` while an in-memory pairing code is pending in that daemon (a helper invite is refused until it expires). | open: functional, not a boundary |
| 15 | info | CLI installs as `<slug>-cli` use the shared `/tmp`; vendor scripts use `mktemp`, but a private `TMPDIR` under the install root would settle it. `secrets.rs`: `MasterKey::from_bytes(*buf)` leaves a stack copy; the recovery-code string is not zeroized. | open: for #2350 |

Nothing else needed a change: the cookie, header hygiene, device-id
refuse-not-remap, content routing, the peer gate, the role's fail-closed
parse, the relay's uid filter and the helper's name rules held against
every attempt above.

### Gates (worktree, 2026-10-03, at `84253931`, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles) |
| `npm test -- --reporter=dot` | **694 files, 7063 tests, all pass** (unchanged: no frontend change) |
| `cargo test -q --workspace --no-fail-fast` | src-tauri **3205 lib (2 ignored) + 168 integration = 3373**; src-core **97**; src-gateway **63** (48 + 6 new + `limits.rs`'s 9 compiled in); 0 failed. One run hit `sysstat::tests::descendant_pids_serves_cache_hit_for_unchanged_generation` (pre-existing, untouched): passed alone and on the full rerun |
| `npm run lint` | 0 errors, **31 warnings** — the same pre-existing ones |
| `cargo clippy --workspace --all-targets -- -D warnings` (rustc 1.97.1) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (the two shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (49 entries) |
| `scripts/privacy-check.sh d5b08338..HEAD` | green |
| `git diff --check df55687c HEAD` | clean |
| `npm run backend:stale` | the open window predates the build — expected: branch `hosted` is not what the window runs |

## P3 part 2

*Written 2026-10-03 by the P3 part-2 agent. Base `418d6f61` (P3 part 1 + its
review). Nothing run on a real server, nothing run as root, no daemon or
gateway started against a real state dir or port: root steps are plans,
`--dry-run` text and fake-machine tests; the daemon ran only inside tests on
temp sockets. The fence of this tab blocks `keyctl` (EPERM, expected), so the
keyring is exercised through the `KeyHold` abstraction. Rationale, as built:
[`context/server_gateway.md`](context/server_gateway.md).*

### Commits

| Commit | Content |
|---|---|
| `2e2e70b5` | #2353 / review findings 12+13: `src-gateway/src/rate.rs` — strangers (unknown account, account with no pending invite and no recent use, unknown device id) counted per source + one shared window; known devices per device, per account, own ceiling; source = rightmost `X-Forwarded-For` behind loopback (`PeerAddr` connect info). `gateway.json` `invite_until` (written by the helper's `invite`); a pair reaches a daemon only while an invite is pending or the account was routed in the last 15 min — never wakes an idle daemon, answers like an unknown account otherwise. |
| `c23b3a57` | #2350 daemon half: `services::server::vault` (`KeyHold`: `KernelKeyring`/`MemoryHold`; set-up + recovery code; ECDH enrolment checked against the pairing key; identity key; signed unlock exchange; wraps follow devices; `subkey`; sealed credential store; `on_unlock`); `/api/v1/secrets{,/enrol,/unlock,/unlock/finish,/setup,/recover}`; `mail_crypt::UnlockMode::Device` + `enable_default`; mail never opens plaintext on a server and reopens on release; `remote_credentials` → vault on a server; `serverd` installs the vault in `main`; finding 15 (no stack copies of K, zeroizing recovery code, private `TMPDIR` for CLI installs). `tests/server_secrets.rs` (own binary: installs the global vault). |
| `8f41c8b8` | Review finding 11 (user decision): `src-gateway/src/sudoers.rs` + helper refuses any account a sudoers rule names (read-only parse of sudoers + includes; fail closed; nsswitch non-`files` refuses) and members of docker/lxd/incus-admin/libvirt/disk — admin role too, re-checked at execution. Closes #2351 (idle daemons keep running). **Not brand-check green** (a test literal); fixed in `00b2bc4a`. |
| `fbf124c9` | #2350 device half: `mobile-web/src/secrets.ts` (enrol + release after each sign-in), `ServerSecrets.tsx` in Server settings (set-up shows the code once, new code, unlock with code), `recovery-code` rotation route, device-mode label in the mail encryption dialog; i18n ×5; UntestedTag `server.secrets`. |
| `3c090785` | #2349: the crate split, as a feature split (see Design). `src-serverd/` (`app-serverd`, bin `<slug>-serverd`); `src-tauri/src/bin/serverd.rs` removed; CI lint of the no-desktop library + `ldd` step; brand tools follow. |
| `00b2bc4a` | brand-check fix for `8f41c8b8`. |
| `a1802cd8` | Server on someone's desktop (user decision): `<slug>-proc` exception group, polkit drop-in, printed fstab line; `check` fails hidepid on a machine with a display manager without them, and `proc_group` when a server user is a member; daemon's own state dir and app home (`daemon::server_dirs`); isolation script follows. |
| `44a1db52` | #2354: `cliInstalls` in the hello; Manage CLIs shows versions + `sudo <slug>-admin-helper cli-install <id>` instead of buttons; UntestedTag `agents.askAdmin`. **Not npm-test green** (BrandMirror knew no `serverAdminHelper`); fixed in `285fd61b`. |
| `45d1920d` | #2355: VM egress proxy requires per-VM `Proxy-Authorization` (`<vm dir>/proxy.token`, baked into the guest's proxy URL); `407` + blocked-log otherwise. |
| `285fd61b` | BrandMirror fix for `44a1db52`. |
| the commit after | this section, plan P3/§3.6/§8/§8.1, TODO rows, file maps, context file. |

### Design (short)

- **Rate limits.** The rule is "a request naming nobody known never spends a
  known user's budget". Known-device sign-ins are never limited by source,
  because a local account can forge `X-Forwarded-For` to 127.0.0.1:8740.
  Residual: a stranger who knows an account name can still exhaust that
  account's pair window or burn its invite (five misses — the daemon's rule).
- **Secrets wiring.** K lives only in the kernel persistent keyring (read
  through `KeyHold` on every use, never cached), so a daemon restart keeps
  mail and saved passwords open and a reboot locks them. The ECDH key is
  **enrolled after sign-in** (signed by the pairing key), not made at pairing
  as §6.8 says — same trust (TOFU of the identity key over the gateway), but
  it also covers devices paired before this. The identity key
  (`<state>/secrets/identity.key`) is unsealed by necessity. The unlock
  exchange is the PWA's: after a reboot every session is gone, so the
  browser client at `/desktop/` sends the user through `/` anyway.
- **Crate split as a feature split (deviation from §3.2).** Moving the
  command bodies into `app-core` would have meant the whole 126-reference
  services→commands closure; instead the library got a default `desktop`
  feature holding Tauri, its plugins, WebKitGTK/GTK, xcb, arboard, keyring
  and dbus-secret-service. Command attributes are
  `#[cfg_attr(feature = "desktop", tauri::command)]` (sed over 688 sites; the
  generator in `build.rs` reads both forms and the cfg of a gated module);
  the window/OS-only modules (clipboard, ide, pdf_clip, presenter,
  print_native, printing, screenshot, subwindow) and every command whose
  signature names a Tauri type are compiled out without it; `lib.rs`'s
  window host (`run`, crash reporter hooks, menus, scrollbar theme) too;
  `platform::x11` and the X11 bits of `apps.rs` fall back to the
  non-Linux stubs; credentials fall back to the vault only. Commands lost
  from the daemon were all `client` or already undispatchable (Tauri-typed),
  except `dev_build_relaunch` (admin, window-only). The daemon is
  `src-serverd/` with `app-lib = { package = "<slug>", default-features =
  false }`; built alone Cargo resolves no desktop feature.
- **Side by side.** The daemon's state dir is `~/.local/share/<slug>-server`
  and app home `~/<slug>-server` unless the environment names others; this
  also changes plan §3.6's layout for every server. Tailscale Serve is the
  only shared resource (desktop Mobile → `--https=10000`).
- **/proc on a desktop.** Only polkit gets the exception group (drop-in, not
  `/etc/group`); the fstab line is printed, never written.
- **VM proxy.** Token, not a unix socket: slirp's `guestfwd` chardev
  semantics for unix sockets could not be verified here, and every client of
  the guest (curl, git, apt, Node/undici, reqwest) sends credentials from the
  proxy URL. An existing VM is re-provisioned once at its next boot (the
  user-data changes → new instance id → cloud-init re-applies; the
  `/etc/environment` line is appended again).

### Done / remaining

Done: #2349, #2350 (except the push), #2353's rate limits and finding 13,
finding 11, finding 15, #2354, #2355's VM proxy, the server-on-a-desktop
work, #2351 closed as decided. Remaining: the "mail locked since reboot" Web
Push (#2350; depends on #2352 Web Push in the gateway); #2353's helper
review and a gateway body cap; finding 14 (helper invite vs pending in-memory
code); the daemon's `--no-default-features` library is linted but its tests
run only in the desktop configuration; `dev_build_relaunch` is not on a
server. Not touched as instructed: #2356, #2339, #2347, the idle stop.

### New live steps for a real server (in addition to § P3's)

1. Build the daemon **alone**: `cargo build --release -p app-serverd`
   (replaces `-p tabtivity --bin tabtivity-serverd`); `ldd
   target/release/tabtivity-serverd` must name no gtk/gdk/webkit/xcb/dbus.
   `libgtk-3-0` is no longer a server package. Install it with the gateway
   binaries as in § P3 step 1.
2. On a machine with a desktop session: `sudo …/tabtivity-admin-helper
   --dry-run install …` lists `groupadd --system tabtivity-proc`, the
   `polkit.service.d/tabtivity-proc.conf` drop-in and the printed fstab line;
   after the real install put that line in `/etc/fstab`, `sudo mount -o
   remount /proc`, then `… check`: `hidepid` ok; log out and in to the
   desktop and run something that needs polkit (e.g. `pkexec true`, a
   network change in Settings) — it must still ask/work. Without the drop-in
   `check` must say `hidepid` FAIL.
3. Root-equivalent refusal: `sudo usermod -aG docker bob` → `… user-add bob`
   fails naming docker; a file `/etc/sudoers.d/bob` with `bob ALL=(root)
   NOPASSWD: /usr/bin/true` → fails naming the rule; remove both again.
4. Secrets: Alice signs in on her phone at `/` (the PWA enrols her device),
   then in the browser Settings → Mobile → Server → Secrets key: **Set up**,
   write down the code. Mail → set up an account (opt into saving the
   password). `sudo systemctl restart tabtivity-serverd@alice`: mail and the
   saved password still open. Reboot the server: mail shows the locked note;
   open the PWA on the phone → mail opens without typing anything. Unlock
   with the recovery code from a fresh browser after revoking every device.
   As Alice in a fenced agent tab: `keyctl show @u` fails (EPERM).
5. Backup check: `sudo cp -a ~alice/.local/share/tabtivity-server /tmp/x`,
   then nothing in it opens the mail store (key.json mode `device`).
6. Side by side: as a user who also runs the desktop app on the server
   machine, open both; `ls ~/.local/share/` shows `tabtivity` and
   `tabtivity-server`; a project created in one is absent from the other's
   list; the desktop's Mobile host on `--https=10000` and the gateway on 443
   both answer.
7. Manage CLIs in the browser as Bob: no Install/Update/Remove buttons,
   the `sudo tabtivity-admin-helper cli-install <id>` line instead.
8. A VM project with Proxy egress (admin): boots, the agent reaches its API;
   from another account `curl -x http://127.0.0.1:<proxy port>
   https://api.anthropic.com` gets `407` and the pill lists "(no VM
   credentials)".
9. Rate limits: from a second tailnet device, loop 700 challenge POSTs with
   made-up device ids; Alice's phone still signs in.

### Gotchas for the reviewer and P3b/P4

- **Build the daemon alone.** `cargo build --workspace` (and `cargo test
  --workspace`) unify features, so the workspace's `tabtivity-serverd` links
  GTK; only `-p app-serverd` on its own is the real daemon. CI's `ldd` step
  does that.
- **New command attribute.** Write `#[cfg_attr(feature = "desktop",
  tauri::command)]`; a command whose signature needs Tauri also gets
  `#[cfg(feature = "desktop")]`. A new window/OS-only module goes under
  `#[cfg(feature = "desktop")]` in `commands/mod.rs` (the generator copies
  that cfg). `cargo clippy -p tabtivity --no-default-features --lib` catches
  a slip.
- **The vault is global and installed only by `serverd`'s `main`.** Tests
  that need it go in their own integration binary (`tests/server_secrets.rs`
  pattern); never call `vault::install` from a lib test.
- `mail_crypt::enable_default` is now the silent-enable path (device mode on
  a server, keychain elsewhere); new callers should use it.
- The daemon's state dir moved (`<slug>-server`); P3 part 1's live steps
  that name `~/.local/share/tabtivity` mean the `-server` one now.
- Privacy-check false positives met: documentation IPs (use RFC 5737 /
  `2001:db8::`), a proxy URL with credentials in a comment.
- P3b's auth-keeper and P4's hub join `units.rs`/`names.rs`; a system
  service that must see all processes goes into `PROC_EXCEPTION_UNITS`.

### Gates (worktree, 2026-10-03, at `285fd61b` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile, web bundles) |
| `npm test -- --reporter=dot` | **697 files, 7071 tests, all pass** (was 694 / 7063) |
| `cargo test -q --workspace --no-fail-fast` | src-tauri **3213 lib (2 ignored) + 169 integration** (+1: `server_secrets`); src-core **99**; src-gateway **78**; **3559 passed, 0 failed**, 22 test binaries |
| `npm run lint` | 0 errors, **31 warnings** — the same pre-existing ones |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib -- -D warnings` / `-p app-serverd` | clean (new CI steps) |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (the two shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries: `src-serverd/Cargo.toml` added) |
| `scripts/privacy-check.sh 418d6f61..HEAD` | green (10 commits, 4445 added lines); pre-commit hook on every commit |
| `git diff --check 418d6f61 HEAD` | clean |
| `ldd target/debug/tabtivity-serverd` (built with `cargo build -p app-serverd` alone) | `linux-vdso.so.1`, `libgcc_s.so.1`, `libm.so.6`, `libc.so.6`, `/lib64/ld-linux-x86-64.so.2` — nothing else |

## P3 part 2 review

*Written 2026-10-03 by the P3 part-2 reviewer. Range `418d6f61..bd805ee5`
(12 commits), worktree `hosted`. Nothing run live, nothing as root, no
daemon/gateway against a real state dir or port; the helper and the
isolation script were not run. `keyctl` is EPERM in this fence (expected).*

### What was checked

- **Vault / crypto:** `secrets.rs` + `vault.rs` + routes in
  `mobile_control/host.rs`/`auth.rs`, `mobile-web/src/secrets.ts`. P-256
  ECDH, HKDF-SHA256, AES-256-GCM with random 96-bit nonces (one use per key
  for the transport key; the per-device KEK is fresh per wrap; the
  credential store reseals with a fresh nonce under one subkey — fine at
  this write rate). Signed start binds context, origin, device id, exchange
  id, X and E; the device checks payload text and signature against the
  identity pinned at enrolment; exchange single-use, 60 s, bound to the
  device id; AAD binds device id + exchange id; replay of an answer to a
  new exchange fails (new E). Revoke deletes the wrap and sessions; a
  revoked device gets `no-wrap`. Daemons are per uid with their own state
  dirs, so a device of A has no path to B's vault. Recovery code 128 bits
  (HKDF, no slow KDF needed). WebCrypto keys non-extractable in the auth
  IndexedDB. Sealed files 0600 via atomic writes in a 0700 dir. Device-mode
  mail never opens plaintext on the silent path; the desktop path
  (`enable_default` → keychain) is unchanged.
- **Rate limits** (`rate.rs`, gateway `pair`/`by_device`): strangers never
  reach a known device's windows; known sign-ins are not keyed by source
  (forgeable `X-Forwarded-For` from a local account); keyed maps bounded at
  4096 with stale sweep + overflow window; `invite_until` gating.
- **Sudoers parser**, `ADMIN_GROUPS`, re-checks at execution, nsswitch.
- **Feature split:** generator reads both attribute forms and gated `mod.rs`
  cfgs; desktop registration unchanged (P0 completeness and
  `CONVERTED_COMMAND_FILES` tests green); compiled-out code in the daemon
  (credentials → vault only, X11 → headless stubs, notifications).
  **Ran the library's tests in the no-`desktop` build for the first time:
  3121, one desktop-keychain test failed** → gated, and CI now runs them.
- **Side by side:** state dir / app home, tmux (`-L <slug>` under
  `/run/<slug>/tmux/<user>` vs the desktop's default server), control
  sockets, agent homes, ports; `check`'s `hidepid`/`proc_group`.
- **Manage CLIs ask-admin**, **VM proxy 407** (128-bit hex token, 0600,
  constant-time compare, other accounts 407; state dir 0700 keeps the seed
  private), i18n ×5, UntestedTag rows, file maps.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **high** | `commands/mail.rs::store_of` armed `vault.on_unlock` for *any* unlock note, and `on_unlock` fires at once while K is held. A passphrase-mode mailbox on a server, a missing `key.json` with sealed leftovers, or a device store whose wrap does not fit K reopened, failed identically and re-armed — one new thread per round, forever, in the daemon. | fixed `d9dd6aed`: only `DEVICE_LOCKED`/`DEVICE_NOT_SET_UP` with K absent at open waits; the listener reopens only such a store. Test `only_a_store_waiting_for_the_secrets_key_reopens_on_release`. |
| 2 | **high** (server remote projects) | The daemon's state dir `~/.local/share/<slug>-server/ssh-control` + the master's `cm-<40>.<16>` exceeds `sun_path` for **every** user name (≥108 bytes), and a system unit has no `$XDG_RUNTIME_DIR`, so `pick_control_dir` kept the too-long path: every ssh master on the server would log in and exit. Part 2's dir move made this universal (part 1: names over five letters). | fixed `f2365522`: last fallback `/tmp/<slug>-ssh-<uid>` (the unit's private `/tmp`), used only when it is a 0700 dir owned by this uid and not a link. Tests for both. |
| 3 | **medium** (desktop regression) | The proxy token changes every existing Proxy VM's user-data once → new instance id → cloud-init's per-instance `ssh` module regenerates host keys (`ssh_deletekeys` defaults on) → `accept-new` refuses the changed key in the per-VM `known_hosts`: the VM was unreachable after its next boot (the handoff's "re-provisioned once" missed this; switching egress mode had the same latent bug). | fixed `6a91339e`: a re-provision (earlier seed, different user-data) drops `<vm dir>/known_hosts` first. Test. |
| 4 | **medium** (fail open) | The sudoers check compared raw tokens: `"alice" ALL=ALL`, `bob,"alice"`, `ali\ce`, `! alice`, `%"staff"`, a quoted `User_Alias` member — all valid sudoers naming the account — were not matched, so the helper would link a sudo-capable account. | fixed `42b81fa2`: quote/escape-aware user-list tokenizer, same cleaning for alias members. Six new cases in `every_way_of_naming_the_account_counts`. |
| 5 | **medium** | `Vault::identity` minted the identity key after checking "not found" *outside* the file lock: two first uses at once (two devices enrolling, enrolment beside an unlock start) each wrote a key; a device that pinned the overwritten one fails every exchange (`untrusted`) and, being `enrolled`, never re-enrols. | fixed `2a2aa1ed`: re-read under the lock. Test `concurrent_first_uses_share_one_identity_key`. |
| 6 | **low** | A device enrolling a **new** ECDH key kept the wrap made for its old one (`wrap_missing` skips devices that have a wrap): it could never release K again (path: a save failure in `secrets.ts` after a successful enrol). | fixed `2a2aa1ed`: `enrol_secrets_key` drops the stale wrap; the route's `wrap_missing` re-wraps while unlocked. Covered in `tests/server_secrets.rs`. |
| 7 | **low** (test gap) | The daemon's no-`desktop` library tests never ran; one failed there. | fixed `ec303ea5`: test gated on `desktop`; CI step `cargo test -p <app> --no-default-features --lib --test server_secrets`. |

### Judgment calls (open, not changed)

- **Same-uid processes outside the fence can read K.** The persistent
  keyring is per uid; only the fence's seccomp blocks `keyctl`. A plain
  shell tab, the user's SSH login, or project code Tabtivity runs on the
  host (build scripts) can `keyctl` it. The design's adversary is a copy of
  the home (backup, admin `cp`), and that holds; say so in the user docs.
- **Set-up and "New recovery code" need only a session cookie**, unlike
  enrolment (pairing-key signature). A stolen browser session can already
  open an unfenced shell (→ K), so a signature would not raise the bar
  today; revisit if server shells get fenced.
- **Revoke does not rotate K**: a revoked device plus an older copy of
  `wraps.json` still opens K offline. Rotation means re-sealing the mail KEK
  and the credential store — a design step.
- **No re-pin path for the identity key**: if `secrets/identity.key` is lost
  (partial restore), every device answers `untrusted` forever. A re-enrol
  on `untrusted` would be TOFU again; needs a decision.
- **The recovery code crosses the TLS-terminating gateway in clear** (the
  device exchange does not). The gateway is root's; acceptable, note it.
- **Persistent keyring expiry** (`persistent_keyring_expiry`, default 3
  days since the last `KEYCTL_GET_PERSISTENT`): a daemon with no request in
  that time loses K; mail stays open in the running daemon (session keys),
  new opens wait for a device. Matches "or after the keyring's expiry".
- **Rate limits:** whoever knows a device id (not a secret) can exhaust that
  device's 30/min and the account's 240/min; during an invite or the 15-min
  active window a pair is forwarded, so timing/answers differ from an
  unknown account (documented residuals).
- `check`'s `proc_group` reads `/etc/group` members only (a primary-gid
  member or an LDAP group is not seen; link-time `check_account` uses the
  full group list). `mail_encryption_decline` still lets a server user keep
  a plaintext store by explicit choice.
- **Exchange table** (32 pending, 60 s): one signed-in device can make
  others' starts answer `rate_limited` for a minute.

### Gates (worktree, 2026-10-03, at `d9dd6aed` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **697 files, 7071 tests**, all pass (unchanged: no frontend change) |
| `cargo test --workspace -q --no-fail-fast` | **3563 passed**, 0 failed, 2 ignored, 22 binaries (src-tauri lib 3216, +3) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` (new CI step) | **3122 + 1 passed**, 2 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo build -p app-serverd` + `ldd` | libc, libm, libgcc_s, vdso, ld-linux only |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 418d6f61..HEAD` | green |
| `git diff --check 418d6f61 HEAD` | clean |
| `npm run mobile:bundle` | not needed (no `mobile-web/` change in the review) |

### Live steps added to § P3 part 2's list

- After step 8 (VM proxy): a Proxy VM **made before this build** boots and
  is reachable over ssh (its host key was re-recorded; no "host key
  changed").
- On the server, a remote (ssh) project as Alice connects, and
  `ls -la /tmp/` inside her daemon's namespace (e.g. from a shell tab:
  `ls -ld /tmp/*-ssh-$(id -u)`) shows the 0700 control dir.
- A passphrase-mode mailbox on a server with the key unlocked: the
  daemon's thread count stays flat (`ls /proc/$(pgrep -u alice -f serverd)/task | wc -l`).

## #2347 per-client PTYs

*Written 2026-10-03, scheduled between P3 and P4. Base `cf642779`. Nothing
run live (AGENTS.md: never start the app or a sidecar against the user's
state dir); one test drives a real tmux server of its own (`-L t2347-<pid>`,
no config, killed and unlinked at the end). TODO #2347 and #2345 (folded
in). Rationale: [`context/web_client.md`](context/web_client.md) (§ "One PTY
per client on a shared tab", "The window follows the client in use",
"A server client's events are addressed").*

### Commits

| Commit | Content |
|---|---|
| `a4061281` | `tmux_local::window_size_policy` — the wrap sets `window-size latest` from tmux 3.2 (else `largest`, as before); `tmux_local::attach_argv` (`-u attach-session -t =<session>`, never creates); comments in `pty_bridge`/`headless`. |
| `804bc196` | `terminal/mod.rs`: `PtyMeta` (`client`, `local_tmux`, `attach_of`) on every registry entry; `join_tab` (a server client's own attach PTY `<tab>@<client>`), `PtyRegistry::{resolve, attachable, release_client}`, `route_move_window_views`; the spawn split into `spawn_pty` (the tab's, bookkeeping as before) and `launch` (shared; an attach PTY carries no tab bookkeeping and streams under the tab id); per-client event routing for `Caller::Client` (#2345). `commands/terminal.rs`: `pty_spawn` joins first and answers `attached`; `pty_write/resize/set_visible/scrollback/remove_view/watch/unwatch/kill` resolve the caller's id (three gained a `Ctx` argument; payloads unchanged). `web_client.rs`: the transport's PTY sets are gone — ownership is the registry's, keyed by the client id a resume keeps; the reap calls `release_client`. File-map rows. |
| `a4501d22` | `TerminalView`: an `attached` spawn types no rename line and re-runs no command; two cases in `AgentHeldInput.test.tsx`. |
| the commit after | TODO #2347/#2345, plan §3.5 and the P2 bullet, `context/web_client.md`, `context/tmux_sessions.md`, P2 live check 5, this section. |

### Design

- **Who gets what.** A server client (`Caller::Client(web-n)`) calling
  `pty_spawn` for tab `X`: if the registry's `X` is alive, a client of a
  local tmux session (`PtyMeta::local_tmux`, recorded when the wrap left
  `cmd = tmux`) and spawned by *another* client, the caller gets an attach
  PTY `X@web-n` — one more tmux client, at the caller's `cols×rows`.
  Otherwise the ordinary spawn, exactly as before (the caller respawning its
  own PTY, no live `X`, or a tab no local tmux holds). A previous attach PTY
  of the caller's is taken first; its view registrations move to whichever
  PTY now serves it. Desktop windows are `Caller::Local` and never reach any
  of this.
- **Ids.** The frontend keeps naming the tab id. `PtyRegistry::resolve`
  maps a server client's id to its attach PTY when it has one — or would get
  one (`attachable`), so the view a pane registers just before its spawn
  lands on its own stream. The attach route carries the tab id
  (`OutputRoute::tab`) for every event and replay. `pty_kill` of an attach
  ends only that tmux client and its route; `pty_kill_scope` still ends
  every PTY of the scope, attach PTYs included (`<tab>@…` keeps the scope
  prefix).
- **Bookkeeping stays with the tab.** Only the tab's own PTY runs the launch
  assembly (`launch_prep::prepare`: fence, MCP grants, Codex binding,
  `agent_turn::bind_tab`, resume) and the end-of-spawn cleanups; an attach
  PTY skips them in `launch`, `teardown_taken` and `kill_all`. Tab id, tmux
  session name, agent session records, Reader, headless owner and scheduler
  are untouched. Offsets for resume are per stream: a page's
  `pty_scrollback` resolves to its own PTY, whose offsets are the ones its
  chunks carried.
- **Leaving.** A page gone past `RESUME_GRACE` → `route_drop_window_views` +
  `release_client`: its attach PTYs end; its tab PTYs end too — unless
  another client still has an attach PTY onto that tab, in which case the
  tab PTY is handed to that client (`PtyMeta::client`) and resized to its
  attach's size (a resize is tmux activity, so under `latest` the window
  follows the heir, not the ghost). The handed-over PTY streams to nobody
  (no views) and ends with its new client. A reloaded page is a new client:
  it attaches to the tabs the old page still holds, and 90 s later gets them
  handed over.
- **tmux `window-size`.** `latest`, from tmux 3.2 — see the context doc.
  Verified on tmux 3.6 with a scratch server: attach, resize and typing each
  make a client the latest; when the latest leaves, the window takes a
  remaining client's size. `largest`/`smallest` measured for the record
  (largest pans the smaller client; smallest pads the larger).
- **Routing (#2345).** `emit_output`/`emit_pty_event`: for a
  `Caller::Client` context, the payload is serialized once and sent with
  `emit_json_to` to each client with a view of the route; no broadcast, no
  `:<label>` copy. `Local`/`System` contexts: unchanged (plain broadcast,
  popout copies).
- **Not covered, by design.** A remote tab (the ssh wrap is
  `new-session -A -D`, which detaches other clients), a container tab and
  every Windows tab keep one shared PTY: a second page re-spawns it as
  before, and since #2345 its output reaches the pages with a view of it.

### Live steps (localhost, Browser access on, the frozen dev build at or after the docs commit, `npm run web:bundle` run)

1. Open a local project in browser page A, open a shell tab, run `seq 1 50`.
   Open the same project in page B (a second browser tab) and the same shell
   tab: B shows the shell (tmux's redraw), A's view is untouched.
   `tmux list-clients -t <the tab's tabtivity-… session> -F '#{client_width}x#{client_height}'`
   (server mode: `tmux -L tabtivity …`) lists **two** sidecar clients (plus
   the desktop window's, if it has the tab open) with different sizes.
2. Make page B's window narrower and type in B: the shell's prompt and a
   long `ls` fit B; page A now shows the narrower window padded. Type in A:
   the window snaps back to A's width. Neither page reflows in a loop.
3. Close page B: within 90 s `tmux list-clients` drops B's client; A keeps
   working, the session stays.
4. With A and B on the tab, close page **A** (the one that opened it first)
   and wait 90 s: B keeps working, `tmux list-clients` still lists two
   clients (A's tab PTY is now B's), and an agent tab's MCP tools (e.g. the
   help server) still answer in B.
5. Reload page B: the tab reappears at once on tmux's redraw of the current
   screen, and nothing is typed into it (no second `/rename`, no re-run
   command).
6. A remote (ssh) tab in two pages: as before (one shared PTY; the second
   page's open restarts the client), output in both — the documented limit.
7. Desktop window alone: open a tab, resize, pop it out, close: unchanged.

### Gates (worktree, 2026-10-03, at `a4501d22` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **697 files, 7073 tests**, all pass (+2: the `attached` cases) |
| `cargo test --workspace -q --no-fail-fast` | **3570 passed**, 0 failed, 2 ignored, 22 binaries (src-tauri lib 3224: +6 `terminal::client_tests`, +1 `tmux_local`, the transport ownership test rewritten) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3129 + 1 passed**, 2 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones; `TerminalView.tsx`'s three are older) |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh cf642779..HEAD` | green |
| `git diff --check cf642779 HEAD` | clean |
| `npm run mobile:bundle` | not needed (no `mobile-web/` change) |

### Gotchas / follow-ups

- **Two pages each deliver the frontend's own scheduled prompts and initial
  input** for a tab both have mounted (pre-existing since P2, not changed
  here except that an `attached` join no longer types a launch line): the
  frontend scheduler gate is "the PTY-owning main-window view", and every
  page is a `main`. Worth a TODO when P4 touches scheduling.
- **A tab PTY's spawn bookkeeping still ends when its last client leaves**
  while the tmux session lives on (as in P2): the agent's MCP tokens are
  revoked and a later page's respawn mints new ones the running agent never
  sees. #2347 only stretches that to "the last client". The headless owner
  (detached sessions) is the long-term answer.
- No UntestedTag: nothing here is a UI element; the browser client's rows
  (`server.banner.down`, `filePicker.title`) already mark the surface.
- `PtyRegistry::resolve` takes `&mut self` (it probes the tab PTY's child
  with `try_wait`); `pty_write` from a server client takes the registry lock
  once more than before. Desktop calls skip it.

## #2347 review

*Reviewer, 2026-10-03, on branch `hosted` over `cf642779..1c75e5d3` (the four
#2347 commits). Nothing run live; no app, sidecar or daemon started; the
tmux-backed test runs on a private `-L t2347-<pid>` server it kills and
unlinks. The user's default tmux server was never touched.*

### What was checked

- **Desktop single window.** Every `pty_*` id command goes through
  `pty_id_for`, which returns the id untouched for any caller but
  `Caller::Client` — desktop windows are `Local`, so resolve, write,
  resize, visibility, scrollback, remove-view, watch/unwatch and kill run
  exactly as before; the three commands that gained a `Ctx` take it as an
  extractor, payloads unchanged. `emit_output`/`emit_pty_event` keep the
  plain broadcast and the `:<label>` popout copies for `Local`/`System`
  contexts (`a_desktop_windows_chunk_is_still_broadcast_with_popout_copies`);
  `terminal-ready`/`-exit`/`-activity` names and payloads are unchanged.
  `route_move_window_views` and `join_tab` are reached only by a server
  client. `spawn_pty` → `launch(…, Some(&opts))` runs the same bookkeeping
  (Codex binding, route, MCP tokens, fence) for every tab PTY. The phone
  bridge (`pty_bridge`) has its own tmux client outside the registry —
  only comments changed. The headless owner and scheduler spawn detached
  through `HeadlessSpawner` (no registry entry), so nothing of theirs can
  be "released". `kill_all` and `teardown_taken` still reap every subtree
  (the walk runs before the attach-PTY `continue`); an attach PTY's child is
  a tmux client with no children, so its end never touches the session or
  the agent. The sidecar/daemon's clean stop still runs `kill_all`.
- **`window-size latest`.** Gated on the same probe as session env (tmux ≥
  3.2; `latest` exists since 3.1), else `largest`. Set with
  `set-window-option -t <session>` in the wrap's trailing commands, so it
  touches only Tabtivity's own sessions — on the default server for the
  desktop and `-L <socket>` in server mode — never the user's other
  sessions, and an older Tabtivity session picks it up at its next attach.
  Desktop alone: one client, no change. Desktop + phone: the phone opens at
  the window's size and only ever resizes to it, so `latest` cannot shrink
  the window to anything the window was not already; a phone typing while
  its adopted size lags a desktop resize flips the window back until the
  desktop types (transient; `largest` held the larger size permanently).
- **Ownership, races, routing** — the findings below. Also verified:
  `attach_argv`'s `-t =<session>` never creates (exact match, no `-A`);
  remote/container/Windows tabs never reach the attach (no `local_tmux`);
  a resume keeps the client id and so its registry ownership; per-stream
  offsets resolve to the client's own PTY; a page's output reaches only
  clients with a view of that route (#2345).

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **Medium** (pre-existing bug (b), widened by nothing but kept by #2347) | The last page of a tab leaving ended the tab PTY while its tmux session lived on: the agent's MCP tokens revoked, fence registration dropped, and the next page's ordinary respawn minted grants the agent never saw — and could type its launch line into the running program. | **Fixed** `a6e47290`: a local-tmux tab PTY nobody looks at is left to nobody (`PtyMeta::client = None`); it ends with its session (tab close, agent exit), at a clean stop or by `pty_kill_scope`; the next page attaches to it (`attachable` accepts an owner-less PTY); exited left-overs are swept on the next release. The tmux test now covers leave → orphan → a later page attaches → the session's end → swept. |
| 2 | **Medium** (live terminal killed) | A shared PTY (remote, container, Windows — or any tab no local tmux holds) spawned by page A and viewed by page B was torn down when A left for good; B's terminal died under it. | **Fixed** `a6e47290`: it passes to a page still viewing it (`a_shared_pty_passes_to_a_page_still_viewing_it`). |
| 3 | Low (functional, browser only) | A login command typed in an attached page marks the page's attach PTY (`pty_write` resolves), but `credential_paste_to_pty` looked up the tab id: the saved-credential paste was refused. A killed attach PTY's login marking also outlived it, and the reap never forgot markings. | **Fixed** `6fe4636b` (paste resolves like `pty_write`; `pty_kill` of an attach forgets it) and `a6e47290` (the reap forgets the markings of what it ends). |
| 4 | Low (one user, hardening) | `<tab>@web-n` ids are guessable: a page could write to, resize or kill another page's attach PTY by naming it, or spawn over it (killing it), or pre-empt another page's attach id with a tab PTY that page's join would then take. Not a cross-user hole (each user has their own daemon and registry). | **Fixed** `a6e47290`: a foreign attach id resolves to an id that names nothing; `join_tab` refuses a spawn over an attach PTY or onto an attach id another client holds. |
| 5 | Low (test flake) | The real-tmux test calls `route_drop_window_views("web-1")` on the process-global router while other `client_tests` hold `web-1` views — a parallel run could drop theirs mid-assert. | **Fixed** `a6e47290`: the tmux and the new test use their own client names. |
| 6 | Info (pre-existing (a)) | "Two pages each deliver scheduled prompts": not so — `AgentScheduleHost`, `AgentContinueHost` and `AgentCronHost` tick only while the page holds the timer lease, one holder per state dir. What remains is a page re-typing a **shared-PTY** tab's initial input on its respawn (`claimInitialInput` is per page). | **Open — TODO #2358** (verify for remote tabs first). |
| 7 | Info | A browser page that `pty_watch`es a PTY without having a view on it gets no output since #2345 (watchers carry no window). Today's only watchers (the VPN terminals) always have a view, so nothing breaks. | Open, noted; record the watcher's window in `route_watch` if a view-less watch ever appears. |
| 8 | Info | A page that closes a tab whose tab PTY it was handed (it also has an attach) ends only its attach on `pty_kill`; the tab PTY ends when the frontend's `local_tmux_kill` ends the session. `agent_turn::on_tab_gone` then runs only via the task end's cleanups, as for any tab whose program exits on its own. | Accepted. |

Judgment calls: an owner-less tab PTY keeps streaming into its route
buffers (capped, no viewers) while the agent works — the cost the desktop
already pays per open tab; under tmux < 3.2 (`largest`) its last size still
counts toward the window's. A handed-over or left-over PTY is never resized
again until someone owns it.

### Gates (worktree, 2026-10-03, at `6fe4636b`, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **697 files, 7073 tests**, all pass |
| `cargo test --workspace -q --no-fail-fast` | **3571 passed**, 0 failed, 2 ignored, 22 suites (+1: `a_shared_pty_passes_to_a_page_still_viewing_it`; two tests extended) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3131 passed**, 2 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh cf642779..HEAD` | green |
| `git diff --check cf642779 HEAD` | clean |

### For the live run

Live steps 3–4 of § #2347 change: after **both** pages close and 90 s
pass, `tmux list-clients` still lists one client (the left-over tab PTY)
and an agent tab's MCP tools still answer when a new page opens the tab;
closing the tab (×) ends it.

## Vault decisions

*Written 2026-10-03 by the vault-decisions agent. Base `7d604a95`. The
four user decisions on the server secrets vault (plan §6.8, P3 part 2
review "Judgment calls"). Nothing run on a server, nothing as root, no
daemon/gateway against a real state dir or port: the daemon ran only in
tests on temp sockets; `keyctl` is EPERM in this fence (expected), so the
keyring is exercised through `KeyHold`. Rationale, as built:
[`context/server_gateway.md`](context/server_gateway.md) § Secrets.*

### Commits

| Commit | Content |
|---|---|
| `0e6ba828` | Daemon half: `vault/rotation.rs` (revoke rotates K, journal + atomic commit + `settle`, deferred while locked, `revoke_offline`, `resume` at start, stale wraps dropped on release); recovery wrap v2 in `secrets.rs` (K wrapped to the code's P-256 key, `A` sealed under K, `identity_binding`, `check_repin`); `Vault::with_key` (mail's device mode under the vault lock; the racy `mail_crypt::device_kek` removed); `rewrap_device_key_file`/`unlock_with_device_key`; `AuthStore::action_challenge`/`verify_action`; routes `/api/v1/secrets/challenge`, `/repin`, signed `/setup` + `/recovery-code`; `GET /secrets` adds `identity`, `recoveryCode`. Tests: `vault::tests` (+6), `secrets::tests` (+2), `auth::tests` (+1), `tests/server_secrets.rs` extended (signed set-up, re-pin offer, second device, revoke over the admin socket → rotation, tablet unlock, old code refused). |
| `f49778aa` | Device half: `mobile-web/src/secretsCore.ts` (crypto with no request layer: `answerUnlock`, `unlockWith`, `signedAction`, `checkRepin`, `repinIdentity`), `authStore.ts` (IndexedDB split from `auth.ts`), `secrets.ts` (pin is first-use only → `untrusted`), `screens/SecretsRepinSheet.tsx`, `ServerSecrets.tsx` (signed set-up/new code, re-pin card, no-recovery-code note); i18n ×5; UntestedTag `server.secrets.repin`, `server.secrets` row extended. Tests: shared re-pin vector in `MobileSecretsRelease.test.ts`, `MobileSecretsRepin.test.tsx` (new), `ServerSecrets.test.tsx` (+3). |
| the commit after | this section; plan §6.8; context file; `DOCUMENTATION.md` § "Hosted server: the secrets key" (new); TODO #2350; file maps. |

### Design

**1. Same-uid readers of the keyring — accepted, documented.**
`DOCUMENTATION.md` (new subsection after Tabtivity Mobile; the server was
not in the user docs before, and `docs/help/` has no server topic, so no
help topic changed), the context file and plan §6.8 now say: fenced agents
can't read K; the user's own shell tabs, SSH logins and project scripts run
on the host can; a copy of the home or a backup can't open it.

**2. Revoking rotates K.** What K seals: `wraps.json` (device + recovery
wraps), `secrets/credentials.json` (passwords, git tokens) and a
device-mode `mail/key.json` (the mail master key's *wrap*; the master key
and the mail rows stay — see "Needs the user"). Protocol, all under the
vault's file lock:

1. `secrets/rotation.json` = `{kid: <new key id>, files: [re-sealed paths]}`;
2. each file re-sealed under K' beside its original (`<file>.next`);
3. new wraps (every remaining enrolled device, the recovery wrap re-wrapped
   to `R`, `kid`, `check` = HKDF(K')[..16]) as `wraps.json.next`;
4. **commit**: rename over `wraps.json`;
5. rename each `.next` over its original;
6. K' into the hold (replacing K); journal removed.

`Vault::new` runs `settle`: journal kid ≠ `wraps.json` kid → the commit
never happened → delete the `.next` files (K still in force, `rotate`
still pending); equal → finish step 5. Then a held key whose check differs
from `wraps.json`'s is cleared (crash between 4 and 6: locked until a
device releases K' — never a wrong key, never data no key opens). An
unreadable journal is left alone (both file sets kept). Revoke =
delete the device's wrap and set `rotate: true` (that save is the revoke);
if K is held, rotate now; if locked, the next release (device or recovery
code) rotates before the unlock listeners run. Releases also drop wraps of
devices no longer enrolled (a revoke no vault saw); `--revoke-device` with
the daemon stopped drops the wrap via `vault::revoke_offline`;
`install_vault` calls `resume` (rotates a pending one if K survived in the
keyring). Forget-all rotates too (recovery wrap only). A re-enrolment's new
ECDH key drops the old wrap without rotating (`drop_wrap`). The old K is
never written anywhere; retiring it = replacing it in the hold.

**Recovery code follows the rotation (preferred option).** v2 recovery
wrap: from code + salt, `r` (P-256; first HKDF output < n) and `A`; K is
wrapped to `R = r·G` (ephemeral X, ECDH, HKDF, AES-GCM), and `A` is sealed
under `subkey(K, "recovery-auth")`. A rotation re-wraps K' to `R` without
the code. v1 wraps (symmetric, from earlier builds of this branch only)
still open; `recover` rewrites them as v2; one met by a rotation is
dropped and `recoveryCode: false` makes the panel ask for a new code.

**3. Re-pin with the recovery code.** The device pin is first-use only now:
an identity that differs from the pinned one (in `GET /api/v1/secrets`'s
new `identity`, or answered by a re-enrol) is never adopted;
`releaseSecrets` answers `untrusted` → the phone shows `SecretsRepinSheet`,
the browser panel a card. `POST /api/v1/secrets/repin` returns the
identity, the recovery wrap's public fields (salt, R, X, nonce, sealed,
authNonce — never the sealed A) and `binding = HKDF(ikm = sealed A, info =
context("identity") ‖ origin ‖ identity)`, locked or unlocked. The device:
code → `r` → ECDH(r, X) → K; code → `A`; AES-GCM-encrypt A under
`subkey(K)` with `authNonce` (deterministic) = the sealed A; recompute the
binding; pin only on a match, then unlock with the normal exchange. The
code never leaves the device. A gateway in the middle cannot forge: it can
wrap a key of its own to the public `R`, but without `A` it cannot produce
the sealed A the device recomputes. Shared vector: `vault::tests::
the_repin_vector_checks` ↔ `MobileSecretsRelease.test.ts`.

**4. Signed set-up / new recovery code.** `POST /api/v1/secrets/challenge
{action}` → `{nonce, expiresAt}` (single use, 60 s, 4 per device, apart
from login challenges); the device signs `context("action")\norigin\n
device\naction\nnonce\nexpiry`, built on its side (the nonce is checked to
be base64url, so the server cannot shape the signed text); `/setup` and
`/recovery-code` take `{nonce, signature}` — without them `403
signature_required`, another key or a replay `403`. The browser client
signs with the same origin's IndexedDB pairing key.

### Live steps (a real server, after § P3 part 2's)

1. In the browser client (paired at `/` first): Settings → Mobile → Server
   → Secrets key → **Set up** works. In a private window that never paired
   at `/`, signed in some other way, Set up says "holds no paired device
   key". `curl` with only the session cookie to
   `POST /api/v1/secrets/recovery-code` → `403 signature_required`.
2. Phone + browser enrolled, mail set up, a saved password. Disconnect the
   phone in the device list while unlocked: daemon log "secrets: rotated
   the key (1 device wraps)"; mail and the saved password still open;
   `secrets/wraps.json` has a new `kid`, no phone wrap; no `*.next` or
   `rotation.json` left in `secrets/` or `mail/`.
3. Reboot: the browser's sign-in unlocks; mail opens. In a fresh browser
   the **same** recovery code still unlocks.
4. Reboot again and revoke a device (`sudo …-admin-helper` revoke) before
   any device signs in: `wraps.json` shows `"rotate": true` and no wrap for
   it; the next unlock by a remaining device logs "rotated the key".
5. `systemctl stop` the daemon, move `secrets/identity.key` away, start it:
   the phone, after signing in, shows "This server's identity key changed";
   a wrong code → "does not confirm this key", nothing changes; the right
   code → trusted, and (after a reboot) mail unlocks without typing again.
   The browser panel shows the same card.

### Needs the user

- **Mail rows are not re-keyed on revoke.** Only the mail master key's
  wrap rotates; re-sealing a whole mailbox was not built. A revoked device
  *plus* an old copy of `mail/key.json` and `wraps.json` still opens mail
  rows written later. The docs point at mail's "Delete and download again".
  Build an automatic mail re-key on revoke?
- **Re-pin residuals.** Someone with a backup of the home *and* the
  gateway's position could make a device re-pin a key of theirs (the
  binding is derived from the sealed A in `wraps.json`) — the same pair
  could already impersonate the daemon with the backed-up identity key. A
  revoked device with an old `wraps.json` knows A (sealed under the old K)
  until a new recovery code is made: suggest "make a new recovery code"
  after revoking a lost device? (Not built.)
- The recovery code still crosses the gateway in clear on `recover`
  (unchanged; re-pin does not send it).
- The phone's re-pin sheet shows once per sign-in; **Later** dismisses it
  until the next sign-in.

### Gates (worktree, 2026-10-03, at `f49778aa` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **698 files, 7080 tests**, all pass (was 697 / 7071) |
| `cargo test --workspace -q --no-fail-fast` | **3580 passed**, 1 failed, 3 ignored, 26 binaries — the failure `sysstat::tests::descendant_pids_serves_cache_hit_for_unchanged_generation` is a pre-existing race (a parallel test bumps `PROC_TREE_GEN`); passes alone ×3 and in a re-run of the lib (**3235 passed**, 3 ignored: +1 the by-hand vector printer) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3140 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 7d604a95..HEAD` | green |
| `git diff --check` | clean |
| `npm run mobile:bundle` | built (`mobile-dist/` is git-ignored, nothing to commit) |

## Vault decisions review

*Written 2026-10-03 by the vault-decisions reviewer. Range
`7d604a95..00c94684` (`0e6ba828`, `f49778aa`, `00c94684`), worktree
`hosted`. Nothing run live, nothing as root, no daemon/gateway against a
real state dir or port; `keyctl` is EPERM in this fence (expected), so the
keyring is exercised through `KeyHold`.*

### What was checked

- **Rotation crash safety.** Every step (`Journal`, `Sealed`, `Wraps`,
  `Commit`, `Moved`, `Held`) against `settle`: `store::write_bytes_atomic`
  fsyncs the file and its directory, `move_in` fsyncs the directory after
  each rename, so every `.next` and the journal are durable before the
  commit rename, and the commit is durable before any `.next` moves in. All
  renames stay in one directory (atomic); the temp names (`wraps.json.tmp`
  for `.next`, `wraps.tmp` for the original) never collide. A failed
  `.next` write (disk full) errors before the commit and `settle` deletes
  the `.next` files (a stray `*.tmp` holds ciphertext under a K that was
  never persisted — harmless). The old K is `Zeroizing` and leaves the
  hold by being replaced (`add_key` on the same description). The key
  check is HKDF(K), so clearing on a mismatch never locks a correct K, and
  files without a check skip it.
- **Concurrency.** Unlock vs rotation, two revokes, mail writes during a
  rotation, revoke vs a release/enrolment in flight, crash between the
  auth store's save and the vault. Findings 1–4, 6, 7.
- **Recovery code.** 128 random bits, HKDF (no slow KDF needed: 2¹²⁸
  offline against `wraps.json`). Binding = HKDF(sealed A, context ‖
  origin ‖ identity). A gateway alone cannot forge it (needs AES-GCM of A
  under `subkey(K)`: the code or `wraps.json`). With the *current*
  `wraps.json` plus the gateway's position it can — as it already could
  with the backed-up `identity.key`. **Old `wraps.json` + revoked device**
  gives the old K → A, and A is the same for the code's whole life
  (`rewrap_recovery` keeps it): with the gateway's position *and* the user
  typing the code into a forged prompt, that pins an attacker identity.
  What that buys is a d·X oracle on the device; turning it into the current
  K still needs the current device wrap's ciphertext, i.e. the current
  `wraps.json` — which with the gateway's position suffices on its own. So
  the residual adds no new route to the current K; it is a forged prompt
  until a new code is made. Replay: the binding names origin and identity;
  an old binding names the old identity only.
- **Signed actions.** Nonce 24 random bytes, single use (spent on any
  verify, also a failed one), 60 s, bound to device and action (the stored
  payload), its own table apart from login challenges; text
  domain-separated (`context("action")` vs `MOBILE_AUTH_CONTEXT` vs
  `context("enrol")`), fields fixed-order, the device accepts only a
  base64url nonce and a safe integer. The browser signs with the
  same-origin IndexedDB pairing key, generated non-extractable. Every
  route that changes K, the code, wraps or identity enumerated: `/setup`
  and `/recovery-code` signed; `/enrol` pairing-signed; `/unlock{,/finish}`
  the exchange; `/recover` needs the code; `/repin` read-only; revoke and
  forget-all only through the admin socket (no HTTP route).
- **Rust ↔ WebCrypto.** `REPIN_VECTOR` is checked by
  `vault::tests::the_repin_vector_checks` (cargo, CI) and
  `MobileSecretsRelease.test.ts` (vitest, CI); HKDF with an empty salt,
  SEC1 uncompressed points, big-endian scalars agree. The browser imports
  `R` with `d` (WebCrypto may check they match), Rust ignores `R` —
  harmless either way.
- **Mail.** Device mode opens, enables and rewraps to device under
  `with_key`; a locked K is `Unavailable(DEVICE_LOCKED)`, never plaintext;
  no vault (desktop) → keychain path unchanged.
- i18n (10 keys × 5 languages), UntestedTag rows `server.secrets` /
  `server.secrets.repin`, `DOCUMENTATION.md` § "Hosted server: the secrets
  key", context file, plan §6.8, live steps.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **medium** | `released` put whatever K a wrap opened into the hold, unchecked. Two releases around a pending rotation (one read its wrap before the commit) left the **retired K held**; `set_credential`, `new_recovery_code` and `wrap_missing` also read K *before* taking the lock. Then a first saved password was sealed under the retired K (unopenable with the current one, openable by the revoked device with old wraps), a device was wrapped with it, or a new code bound to it. | fixed `69ba6884`: a release holds K only if it matches `wraps.json`'s check, under the lock; every K read that seals takes the lock first. Test `a_retired_key_and_a_stale_device_list_change_nothing`. |
| 2 | **medium** | Routes read the device list outside the vault's lock; a revoke racing a release or an enrolment let `wrap_missing`, or the release's pending rotation, **wrap the new K for the revoked device**. | fixed `69ba6884`: `Vault::revoked` remembers devices revoked while it runs (forget-all passes every id); rotation and `wrap_missing` skip them. Same test. |
| 3 | low | `AuthStore::revoke`/`forget_all` saved `devices.json` *after* the vault: a crash between left the device paired on disk with K rotated away, and the next release wrapped it again (revoke silently undone). | fixed `69ba6884`: saved first; a crash now leaves an unlisted wrap the next release drops and rotates for. |
| 4 | low | Daemon start read an unreadable `devices.json` as "no devices": `resume` would drop every device's wrap and rotate. | fixed `69ba6884`: `read_secrets_device_keys` returns `Result` (missing file = none); start skips `resume` on an error. Test `an_unreadable_device_file_is_an_error_not_an_empty_list`. |
| 5 | low (v1 wraps only, branch builds) | `start_unlock` and `set_up` keyed "set up" on a recovery wrap: after a rotation dropped a v1 wrap, devices got `not-set-up` and a second set-up was accepted (would orphan K). | fixed `69ba6884`: `is_set_up()`. Extended `a_v1_recovery_wrap_…` test. |
| 6 | low | A rotation whose post-commit moves failed was settled only at the next daemon start; a release in between held K' with the credential store still under K. | fixed `69ba6884`: a release settles first. |
| 7 | low | `mail_crypt::forget` removed `key.json` outside the vault's lock: a concurrent rotation moved `key.json.next` back in and the reset's enable failed "already encrypted". | fixed `604acfc2`. |

### Judgment calls (open, not changed)

- **A stale list can also drop a wrap**: a device enrolling at the moment
  another device's release runs is missing from the release's list, so
  `catch_up` drops its fresh wrap and rotates (needless); that device has
  no wrap until another enrolment or release while unlocked. Benign.
- **`mail_crypt::rewrap` away from device mode** is not under the vault's
  lock (its keychain/passphrase branches call `remote_credentials`, which
  takes the same lock). Nothing calls `rewrap` today; whoever wires it
  must split the file write out first.
- **A recovery code's A outlives rotations** (finding-free residual above):
  suggesting "make a new recovery code" after revoking a *lost* device
  would close it — the handoff's open question to the user stands.
- A gateway answering `enrolled: false` makes the device re-enrol a new
  ECDH key, dropping its wrap (pre-existing; availability only).
- The tombstones are in memory; after a restart every list is read fresh
  from the saved device file (finding 3 makes that file authoritative).

### Gates (worktree, 2026-10-03, at `604acfc2` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **698 files, 7080 tests**, all pass (unchanged: no frontend change) |
| `cargo test --workspace -q --no-fail-fast` | **3583 passed**, 0 failed (src-tauri lib 3237, +2), 3 ignored; the `sysstat` race did not fire this run |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3142 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 00c94684..HEAD` | green |
| `git diff --check 7d604a95 HEAD` | clean |
| `npm run mobile:bundle` | not needed (no `mobile-web/` change in the review) |

### Live steps added to § Vault decisions' list

- After step 4: with the server locked, revoke a device and at once sign
  in on a remaining one: `wraps.json` lists no wrap for the revoked device
  and has a new `kid`; mail and the saved password open.
- While unlocked: `systemctl stop` the daemon, copy
  `mobile-control/devices.json` aside and put `{` into it, start the
  daemon (it may then refuse to serve — the auth store cannot open): the
  log says the rotation waits, and `wraps.json` still lists every device.
  Restore the file and restart.

## Mail re-key on revoke

*Written 2026-10-03 by the revoke-follow-ups agent. Base `743dc8bc`. The
two user decisions of 2026-10-03 on device revocation (plan §6.8): a revoke
re-keys the mailbox, and the Server settings ask for a new recovery code
afterwards. Nothing run on a server, nothing as root, no daemon/gateway
against a real state dir or port: the daemon ran only in tests on temp
sockets; `keyctl` is EPERM in this fence (expected), so the keyring is
exercised through `KeyHold`. Rationale, as built:
[`context/server_gateway.md`](context/server_gateway.md) § Secrets (the two
new points), [`context/mail_encryption.md`](context/mail_encryption.md).*

### Commits

| Commit | Content |
|---|---|
| `3fdfd335` | Recovery-code advice, daemon half: `WrapFile::new_code_recommended` set by every revoke that drops a wrap (`revoke_where`, `revoke_offline`, a stale wrap at release), carried by rotations, cleared only by `new_recovery_code`; `VaultStatus` + `GET /api/v1/secrets` `newCodeRecommended`. Tests: `vault::tests::a_revoke_recommends_a_new_recovery_code_until_one_is_made`, `tests/server_secrets.rs` (tablet sees the advice after the revoke; its signed new code clears it). |
| `95dc5320` | Mail re-key: `mail_crypt` (`MailKeyFile::previous`, `MailKeys::{previous, open_any, rekeying, same_master, fingerprint}`, `rotate_device_key_file` replaces `rewrap_device_key_file`, `retire_previous{,_with}`, `write_bytes_durable`, `side_files`); `MailStore` (keys swappable under `conn`, every write reads them under `conn`, ring-aware reads, `SEALED_TABLES`, `rekey_step{,_inner}`, `rekey_progress`, `rekey_clear`); `mail_pgp` (`PgpKeyring` reads with old wraps, refuses writes after a key switch, `reseal_keyring`); new `services::mail_rekey` (`run` behind a `Host` trait, `reseal_side_files`, status); `Vault::on_rotate` + `mail_dir`; `commands::mail` (`refresh_keys`, `after_rotation`, `start_rekey`, `RekeyHost`, side-file writes under `side_files`); `GET /api/v1/secrets` `mailRekey`. Tests: `mail_rekey::tests` (+6), `vault::tests` (+1, `assert_opens` now checks the fresh master), `tests/server_secrets.rs` (fresh master after the revoke, the old K opens no mail key, `mailRekey: waiting`, a full pass + `retire_previous` through the installed vault). |
| `3d95b930` | UI: `ServerSecrets.tsx` (advice card with **Make a new recovery code** while unlocked, "unlock first" while locked; re-key status line, polled every 3 s while running), phone `screens/SecretsNewCodeSheet.tsx` after sign-in (`secrets.ts` `newCodeAdvised`/`makeNewRecoveryCode`, signed); i18n 8 keys × 5; UntestedTags `server.secrets.newCodeAdvice`, `server.secrets.mailRekey`. Tests: `ServerSecrets.test.tsx` (+3), `MobileSecretsNewCode.test.tsx` (new, 2). |
| the commit after | this section; plan §6.8; both context files; `DOCUMENTATION.md` § "Hosted server: the secrets key"; file maps; TODO #2350. |

### Design

**Key ring, not a second store.** The rotation's mail `key.json` holds a
fresh master (`wrapped`) and every master it held before in `previous`
(newest first), all wrapped under the new K's KEK. `unwrap_master` opens
them all (one that does not open fails the unlock: never half-open).
Reads try the current master, then each previous one (`open_any`); writes
use the current one only. So mail written from the switch on is under a
master no old K ever wrapped, and a crash at any point leaves every value
readable by the key set on disk. The rotation's journal already makes the
`key.json` switch atomic with the K switch.

**No stale writer.** `MailStore::keys` is a leaf mutex; every write reads
its keys while holding the connection lock (`put_blob`, `stage_attachment`,
`set_reply_key`, `agent_mark` moved under it), and `switch_keys` takes the
connection lock, so nothing is sealed under replaced keys after a switch
returns. The files beside the database (accounts, filters, contacts, PGP
keyring) are written under `mail_crypt::side_files`, which holds a switch
count: `refresh_keys` bumps it and publishes the session keys under it
before switching the store; a `PgpKeyring` opened before a switch refuses
to write after it ("try again").

**The pass** (`MailStore::rekey_step`, one batch per call, ≤ 200 rows or
4 MB of plaintext, under `conn`): stage 0 the keyed digests
(`rekey_digest_columns`: folders, the remote-content list, agent marks);
1..7 each table of `SEALED_TABLES` by rowid; 8 blob files (re-sealed under
their new keyed name, rows re-pointed in the batch's transaction, old
files deleted after the commit — the marker's `unlink` list repeats the
deletion after a crash); 9 the outbox. Every value is re-checked under the
current key, so the marker (`meta.rekey_cursor`: target fingerprint, stage,
rowid / last blob name) is only a shortcut and a stale one costs time. A
new target (second revoke) restarts the pass. Then `reseal_side_files`
(re-seal + fsync each), then `retire_previous` under `Vault::with_key`:
only if `key.json`'s current master is still the target (`Ok(false)` →
refresh, pass towards the newer one), written with fsync. Locked at that
point → status `waiting`, an `on_unlock` listener finishes it. The thread
sleeps 20 ms between batches.

**Lock order** (the review's deadlock warning): `REFRESH` → the vault's
lock (taken and released inside `mail_crypt::unlock`) → `MailState`
(taken and released) → `side_files` → the store's connection → the keys'
leaf mutex. The vault's lock is a leaf towards mail: under it only
`key.json` is read or written (`rotate_device_key_file`,
`retire_previous_with`, `forget`), never the database or the side files,
and its unlock/rotation listeners run after it is released (rotation
listeners spawn a thread). `side_files` → vault happens (a side-file write
whose `file_keys` does the silent unlock); vault → `side_files` never.
`mail_crypt::rewrap`'s non-device branches are still outside the vault's
lock, as the review asked; nothing calls `rewrap` (it now carries
`previous` along).

**Durability.** SQLite commits are durable (WAL, `synchronous` FULL by
default); new blob files, re-sealed staged/side files and the retired
`key.json` go through `write_bytes_durable` (fsync file, rename, fsync
dir); side files a normal writer wrote non-durably since the switch are
fsynced by the side-file pass before the retire.

**Not done, stated:** no `VACUUM` after the pass (freed pages may keep
old-master ciphertext of mail from before the revoke, which the revoked
device could read anyway); `reply_key` digests are not recomputable (the
`In-Reply-To` is not stored) and keep the old key until their message is
re-synced — the replies strip of older Sent mail may miss entries; they
reveal equality only, of mail from before.

**New recovery code.** `new_code_recommended` in `wraps.json` (set by a
revoke that drops a wrap, not by `drop_wrap`; carried through rotations;
cleared by the signed new-code route only). Browser: a card in the
secrets panel. Phone: `SecretsNewCodeSheet` once per sign-in after the
release, **Make a new recovery code** signs with the pairing key and shows
the code once; **Later** keeps the advice.

### Live steps (a real server, after § Vault decisions' list)

1. Phone + browser enrolled, mail set up with a few hundred messages and
   attachments, a filter rule, a saved password. While unlocked,
   disconnect a third device (or the phone) in the device list. Browser
   Settings → Mobile → Server → Secrets key: the "New recovery code
   recommended" card and "Re-encrypting your mail … %" climbing, then
   gone. Daemon log: "rotated the key", later "re-keyed the mailbox; the
   previous key is retired". Mail lists, opens bodies and attachments,
   syncs and sends throughout. `mail/key.json` has no `previous` entry
   afterwards; no `*.rekey` files in `mail/`.
2. The phone (if still paired) after signing in: the "New recovery code
   recommended" sheet; **Make a new recovery code** shows a code; the
   browser card is gone after a refresh. The old code no longer unlocks.
3. Revoke again, and `systemctl restart` the daemon while the percentage
   is still climbing: after the restart, opening mail resumes it (the
   panel shows the percentage again or "waiting"), and nothing reads as
   damaged.
4. Revoke while locked (after a reboot, before any device signs in, via
   the admin helper): nothing changes in `mail/` yet (the rotation waits);
   once a remaining device signs in, the rotation runs, mail reopens and
   the re-key runs and finishes (panel: the percentage, then nothing).
5. Two revokes in quick succession while unlocked: one pass ends with
   `previous` empty; mail opens.

### Needs the user

- Live verification of all of the above (UntestedTags
  `server.secrets.mailRekey`, `server.secrets.newCodeAdvice`).
- The re-key starts when the daemon's mail store is open (any mail
  command); a rotation with mail never opened re-keys at the first open.
- The replies strip / `VACUUM` residuals above — say if either should be
  closed (a `VACUUM INTO` at the end would block mail for its duration).

### Gates (worktree, 2026-10-03, final tree = `3d95b930` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **699 files, 7085 tests**, all pass (was 698 / 7080) |
| `cargo test --workspace -q --no-fail-fast` | **3591 passed**, 0 failed, 3 ignored (src-tauri lib 3245, +8); the `sysstat` race did not fire |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3150 + 1 passed**, 3 ignored, on a re-run; the first run had 1 failure in `codex_bind::tests::a_watched_tree_is_walked_only_after_a_change` (untouched file, timing; passes alone ×3) |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 743dc8bc..HEAD` | green |
| `git diff --check` | clean |
| `npm run mobile:bundle` | built (`mobile-dist/` is git-ignored) |
| `3fdfd335` alone (scratch export) | `cargo test -p tabtivity --no-default-features --lib --test server_secrets`: 3143 + 1 passed |

## Mail re-key review

*Written 2026-10-03 by the re-key reviewer. Range `743dc8bc..d5695eed`;
fixes on top. Nothing run on a server, nothing as root, no daemon against
a real state dir or port, the user's mail store untouched.*

### What was checked

- **Crash points**: blob written / rows committed / old file not yet
  deleted (the marker's `unlink` list), mid side-file reseal
  (`write_bytes_durable`: tmp + fsync + rename + dir fsync), mid table
  batch (one transaction with its marker), between the last batch and the
  retire, after the retire before `rekey_clear`. Durability: bundled
  SQLite's `synchronous` is FULL (no `SQLITE_DEFAULT_WAL_SYNCHRONOUS` in
  `libsqlite3-sys`' build flags); the vault's `key.json` move-in is synced
  before `notify_rotated`. No path found that leaves a value no key on
  disk opens, apart from the blob adoption fixed below.
- **Concurrency**: every `seal_*`, `digest_of`, `agent_mark_key`,
  `blob_name` and `seal_staged` call in `mail_store.rs` runs under `conn`
  (enumerated); `switch_keys` takes `conn`; sync writes, search
  (decrypt-on-scan via `open_any`), delete (+ `prune_blobs_locked`), move
  (`folder_id` only — AAD unaffected), account removal, drafts/staging, a
  second revoke mid-way (target change resets the marker; a dropped
  marker's `unlink` files are still found by the next blob stage), a mail
  reset during the pass (the thread's old `Arc<MailStore>` writes to the
  unlinked database on Linux; its blob/outbox/side-file passes skip files
  of the new store, which open under no key of its ring; its retire sees a
  different master and stops).
- **Lock order**, every nesting: `REFRESH` → {`MailState`, vault, `side_files`
  → `conn`}; `MailState` → vault (open); `side_files` → vault (`write_*`'s
  silent unlock, the reset's `forget`/`enable_default`); `side_files` →
  `conn` (`switch_keys`); `CONTACTS_LOCK` → `side_files`. No reverse edge:
  the vault's lock touches only `key.json`, its unlock/rotation listeners
  run after release and spawn or only flag (`start_rekey`);
  `PgpKeyring::write` takes `side_files` itself and is never called under a
  caller's guard; `MailStore` methods never take `side_files`.
- **Security**: the tests' "revoked device" is K1 plus the old `key.json`
  (`f.old` derives from it) — what such a device has; the old master opens
  no checked column, blob, staged file, side file or the key file. The
  new-code flag is cleared only by `new_recovery_code` (signed route);
  every `WrapFile` load/save round-trips it, rotations carry it.
- **Desktop**: `previous` is empty and skipped in `key.json`; `open_any`
  returns the same errors as `open`; no `on_rotate` without a vault. The
  only desktop-visible change: `put_blob` and `stage_attachment` now hold
  the store's lock while writing their file.
- UI: i18n (now 9 keys × 5), UntestedTags, the phone sheet, polling.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | Medium (perf) | The blob pass ran two `UPDATE … WHERE raw_blob/blob = ?` per moved file. Neither column is indexed and `raw_blob` sits behind the bodies, so each read the whole body cache: up to 400 full scans per batch under the store's lock. | Fixed `d299a57a`: one temp-table join per table per batch. |
| 2 | Low (data loss) | A file already under a blob's new name (same bytes again since the switch — `put_blob` writes unsynced — or a torn write) was adopted unchecked and unsynced, then the old file deleted: power loss or a torn copy left rows naming nothing readable. | Fixed `d299a57a`: adopted only if it opens under the current key, synced first; else rewritten. Test `a_blob_already_under_its_new_name_is_adopted_only_if_it_opens` (fails on the old code; also covers one blob shared by two rows). |
| 3 | Low–medium (security) | `on_rotate` was registered after the store's first open. A rotation committing during that open (an open can take long: migration, vacuum; `install_vault` resumes pending rotations at daemon start) went unheard: new mail sealed under the revoked device's master, no re-key, until a restart. | Fixed `0b92e183`: registered before the open; its refresh waits for the runtime lock. Ordering only, not unit-tested (global vault + command state). |
| 4 | Low (data loss) | A mail reset did not take `side_files`: a re-key reading a side file before the reset removed it and writing it after the carried copy would leave the account list / filters / address book / keyring under the destroyed key. | Fixed `0b92e183`: the reset holds the lock until its files are written (released before `adopt_keys`). |
| 5 | Low (security) | A rotation with no store open left the side files' silently unlocked session keys on the old master: account/filter edits were sealed under it until the store opened. | Fixed `0b92e183`: `refresh_keys` follows the key file for the session keys too. |
| 6 | Low (UX) | With the key unlocked but mail not opened since the rotation, the panel said the re-key waited for a device to unlock the key. | Fixed `4b8bb4ca`: "starts the next time mail is opened" (`server.secrets.mailRekey.waitingOpen`, 5 languages; test updated). |

### Open, judgment calls (not changed)

- **Late blob reference.** A blob `put_blob` wrote under the old keys
  before the switch and that is referenced only after the blob stage moved
  it would name a deleted file. Same class as `prune_blobs_locked`'s
  existing race with a concurrent delete; the window is microseconds
  (`put_blob` → `put_attachment`/`cache_body` back to back) against a
  blob stage that starts ≥ 8 batches after the switch. Cheap close if
  wanted: re-seal an *unreferenced* old blob in place under its old name.
- A reader holding a blob name from `attachment()` can fail once if a
  batch moves that blob before its `get_blob`; a retry works.
- **Lock hold times.** A table batch reads all ≤ 200 rows even when the
  4 MB cap stops early (body read amplification); a blob batch does up to
  200 durable writes (two fsyncs each) under the lock — well under a
  second on SSD, seconds on an SD-card/HDD server. Options: a smaller cap
  on moved files per batch, or `syncfs` once per batch on Linux.
- **(a) No VACUUM.** Old-master ciphertext of mail written *after* the
  revoke exists only for writes between the rotation's commit and the
  store's switch (milliseconds; finding 3 removed the case where it lasted
  until a restart). A probe (SQLite 3.46) confirms a same-size UPDATE
  overwrites the record in place, overflow pages included, so after a
  checkpoint the main file holds no old copy of a re-sealed row. What can
  remain: WAL frames from before the pass (until reused) and pages freed
  by deletes or size-changing updates since the revoke. `secure_delete=ON`
  while re-keying is cheap but does not touch WAL frames; a
  `wal_checkpoint(TRUNCATE)` before the retire drops them (one statement);
  an incremental vacuum needs `auto_vacuum` set at creation (a full VACUUM
  to switch) — not cheap. Recommendation if wanted: TRUNCATE at the end of
  the pass + `secure_delete` while `rekeying()`.
- **(b) `reply_key` under the retired key.** To someone holding the old
  master and the database it reveals equality only — which pre-revoke
  messages answer a given `Message-ID` — nothing written after the switch
  (a re-sync rewrites the key under the new one). It *is* recomputable for
  every lookup that matters: `replies_to` digests a stored message's
  `rfc_message_id`, which the messages batch already opens; per row,
  `UPDATE messages SET reply_key = new WHERE reply_key IN (old digests)`
  through the existing `messages_by_reply_key` index would restore the
  replies strip and drop the old-key digests. Say if wanted.
- The "failed" status says it is retried at the next unlock; in practice
  at the next rotation, daemon restart or reboot (K stays held otherwise).
- `*.rekey` temp files a crash leaves mid-write are never cleaned (sealed
  under the current key; clutter only). Live step 1's "no `*.rekey`
  files" can fail after a crash — not a defect.
- The thread is not joined at shutdown: process exit ends it and every
  step is crash-safe (tested); a panic in it would leave `REKEY_RUNNING`
  set until restart (no panicking path seen).

### Gates (worktree, final tree = `4b8bb4ca` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **699 files, 7085 tests**, all pass |
| `cargo test --workspace -q --no-fail-fast` | **3592 passed**, 0 failed, 3 ignored (+1); neither known flaky test fired |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3152 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 743dc8bc..HEAD` | green |
| `git diff --check` | clean |
| `npm run mobile:bundle` | not needed (no `mobile-web/` change in the fixes) |

## P3b

*Written 2026-10-03 by the P3b agent. Base `b9a0b16a` (P0–P3, #2347, the
vault decisions, the mail re-key and their reviews). Plan §10 P3b: the
admin-only Agent credentials panel, direct API-key delivery, and the
per-user, per-CLI choice between one's own login and the admin's key
(§5.2, §5.4). Nothing run on a server, nothing as root, no daemon, gateway
or keeper against a real state dir or port, no real API key anywhere: the
keeper ran only in tests on temp sockets with an injected uid classifier,
the daemon side against a fake keeper. Rationale, as built:
[`context/server_gateway.md`](context/server_gateway.md) § Admin-provided
API keys.*

### Commits

| Commit | Content |
|---|---|
| `ccadf849` | Gateway crate: `keys_wire.rs` (the keeper's JSON-line protocol, shared by `#[path]`), `keeper.rs` (the key keeper: `/var/lib/<slug>-auth/<cli>/api-key` 0600; `Peers` by `SO_PEERCRED` — the gateway's account sets/removes/lists, never reads; a server user per `helper::check_account` lists and fetches; others refused; audit rows without the key, fetches debounced per user/CLI/10 min; `ask` client; `activation_listener`); `<slug>-gateway keeper` subcommand; units `<slug>-auth-keeper.socket` (`/run/<slug>/auth.sock`, root, `0666`) and `.service` (`<slug>-auth`, `StateDirectory=` 0700, `PrivateNetwork=`, AF_UNIX only); `install` adds the account and enables the socket; gateway `/gateway/v1/agent-keys` (GET, admin) and `/agent-keys/{cli}` (PUT/DELETE, admin, exact origin, own audit rows); `GatewayConfig.keeper_socket`. |
| `acceb24a` | Daemon: registry column `api_key_env` (Claude `ANTHROPIC_API_KEY`, Gemini `GEMINI_API_KEY`, Vibe `MISTRAL_API_KEY`); `services::server::agent_keys` (choice file, keeper client, `inject_env` in both fence wraps and the Host session, `holds_admin_key`, `choose`); `agent_auth` "never both" (`beside_admin_key`); `LoginStatus` + `api_key_env`/`admin_key_offered`/`uses_admin_key`; command `agent_login_use_admin_key` (Core, `commandClasses.ts` regenerated); `tmux_local::SECRET_ENV` + the three variables; daemon writes the agent shims and answers `--agent-shim` (`mark_server_process`); `backend-stale.sh` watches `keys_wire.rs`. |
| `b7c5f4b0` | Browser: `ServerAgentKeys.tsx` (admin's Agent credentials cards inside Server settings), the Use the administrator's key / Use my own login switch in Manage CLIs → Agent logins; i18n ×5 (18 keys); UntestedTag `server.agentKeys`, `agents.adminKey`; `ServerAgentKeys.test.tsx` (4 tests). |
| `787b7c61` | `scripts/server-isolation-test.sh`: the keeper's key dir unreadable to both users, the keeper refuses them `status`/`remove`, lists the offer, refuses `nobody` (needs `nc -U`). |
| `a34c1974` | Docs: plan P3b/§5.4/Q2, context file, file maps, `DOCUMENTATION.md` § Hosted server: the administrator's agent API keys, TODO #2359–#2363. |
| `a368b3bc` | Server tmux tabs carry the daemon's PATH (shims first): the tmux server is its own unit's, so panes never reached the shims a typed CLI needs. |
| the commit after | this section; context/TODO notes on `a368b3bc`. |

### Design (short; the rest is in the context file)

- **Where the key lives.** Exactly §5.4: `<slug>-auth`'s
  `/var/lib/<slug>-auth/<cli>/api-key`, `0600` in a `0700` state dir;
  never `settings.json`, the gateway's state or a home. The keeper is
  `<slug>-gateway keeper` (one binary, no new name for the brand tools),
  socket-activated, hardened past the gateway.
- **Who gets it: by uid only.** The gateway (its role check is the admin
  authority, as for the policy) may set/remove/list but never read a key
  back; a server user's own uid may fetch. The socket is `0666` in the
  root-owned `/run/<slug>` (no squatting); fences mount a tmpfs over
  `/run`, so no fenced agent reaches it. `user-remove` drops the account
  from `<slug>-users`, which ends its access at once.
- **The choice is the user's** (`agent-auth/admin-keys.json`), per CLI,
  written only on a server and (switching on) only with a key on offer.
  **Never both:** for a chosen CLI the user's own login copies and
  Claude's `oauthAccount` leave every agent home (the store keeps them);
  a refreshed own login a tab writes is still adopted, a file holding the
  admin's key never, nothing when unknowable.
- **Delivery** is per spawn, uncached, into the CLI's variable, in the
  same place `copilot_auth` injects its token (both fence wraps → agent
  tabs and the shell shim; the Host session). tmux ≥ 3.2 carries it from
  the client's environment, never argv. Withdrawn/unreachable → the spawn
  fails naming the way back (no silent fall-back to a login the home no
  longer has). Remote and container agents: nothing (#2361).
- **Audit:** the keeper's `audit.jsonl` (set/remove/delivered) and the
  gateway's rows for the admin's requests; never the key. The panel's
  "used lately by" reads the keeper's delivered rows (30 days).

### Done / deferred

Done: the panel, direct delivery (agent tabs, Host session, typed CLI via
the shim — on a server now actually reachable, `a368b3bc`), the per-user
choice, "never both", revocation for new spawns, audit, isolation checks.
Deferred: **#2359** Codex (key only in its login file); **#2360** verify
the three Q2 rows live and the CLIs' first-use prompts (Claude asks once
per home whether to use an environment key — "No" is its recommended
answer); **#2361** remote/container agents; **#2362** the daemon starts
none of the window's agent start-up (agent_auth keeper loop, imports,
SessionStart hook, `agent_turn`) — found here, not P3b's; **#2363** the
live run. P5 (not touched): the broker with budgets, the shared consumer
login.

### Live steps on a real server (the exit; after § P3's and § P3 part 2's)

1. Build and install as in § P3 step 1 / § P3 part 2 step 1 (the keeper is
   in `tabtivity-gateway`). `sudo …/tabtivity-admin-helper --dry-run install
   …` lists `useradd --system … tabtivity-auth` and `systemctl enable --now
   tabtivity-auth-keeper.socket`; run it. `systemctl status
   tabtivity-auth-keeper.socket` active; `ls -l /run/tabtivity/auth.sock`
   `srw-rw-rw- root root`.
2. Alice is admin (`user-add alice --admin`), Bob a user; both signed in to
   Claude on their own logins (§ P3 step 9).
3. Alice, browser: Settings → Mobile → Server → **Agent credentials**: cards
   for Claude, Google Gemini, Mistral Vibe (no Codex). Paste a real
   Anthropic key into Claude → **Save key** → "offered since … by alice";
   the field empties and never shows the key again. `sudo ls -la
   /var/lib/tabtivity-auth /var/lib/tabtivity-auth/claude` → `drwx------
   tabtivity-auth`, `api-key` `-rw-------`. Bob's Server settings show no
   such panel; `curl` with Bob's cookies to `/gateway/v1/agent-keys` →
   `403`.
4. Bob: Settings → Manage CLIs → Agent logins → Claude → **Use the
   administrator's key** → "runs on the administrator's API key". As Bob:
   no `.claude/.credentials.json` in any
   `~/.local/share/tabtivity-server/agent-homes/*/`, and no `oauthAccount`
   in their `.claude.json`; `agent-auth/claude/` still holds his login.
5. **The exit:** Bob opens a Claude agent tab (Claude asks once whether to
   use the key: Yes; `/status` names the API key) while Alice opens one in
   her account (`/status`: her own subscription). Both answer a prompt.
   Alice's Agent logins row is unchanged.
6. No trace on disk or argv: as Bob, `grep -rl "<the key's last 16
   characters>" ~/.local/share/tabtivity-server ~/tabtivity-server` → none;
   `sudo grep -l "<same>" /proc/*/cmdline` → none. In Bob's agent, a Bash
   tool call `printenv ANTHROPIC_API_KEY` shows it (the accepted exposure);
   in Alice's, nothing. In Bob's fenced tab `ls /run/tabtivity` → nothing.
7. Bob types `claude` in a shell tab: it runs fenced (`echo
   $TABTIVITY_AGENT_FENCE` inside → `1`) on the admin's key.
8. Alice's card now says "used lately by bob". `sudo tail
   /var/lib/tabtivity-auth/audit.jsonl` → `agent-key-set` (alice),
   `agent-key-delivered` (bob, claude); `sudo tail
   /var/lib/tabtivity-gateway/audit.jsonl` → `agent-key-set`; no key in
   either.
9. Alice → **Withdraw**: Bob's running tab carries on; Bob's next Claude tab
   fails with "the administrator no longer offers an API key; switch back
   …"; his row says "no longer offered". Bob → **Use my own login**: his
   login is back in the homes, a new tab runs on it.
10. `sudo scripts/server-isolation-test.sh alice bob` (needs `nc`, package
    `netcat-openbsd`): the keeper section passes.
11. Q2 rows (#2360): repeat 3–5 with a Gemini key (`/auth` may need "Gemini
    API key" once) and a Mistral key for Vibe.

### Gotchas for the reviewer and P4

- `src-gateway/src/keys_wire.rs` joins `wire.rs`/`policy.rs` as a file the
  daemon compiles by `#[path]` (std + serde only; `backend-stale.sh`
  watches it).
- **Fake keys in tests** must not look like a vendor's: the privacy check
  blocks Anthropic-shaped key literals and a vendor key variable followed
  by `=` and a value. Use `fake-key-…`.
- `tmux_local::SECRET_ENV` must list every registry `api_key_env` (a test
  enforces it); adding a CLI row means adding its variable there.
- The keeper resolves peers through NSS under `PrivateNetwork=yes`:
  `files`/`systemd`/sssd's unix socket work, an NSS module that needs the
  network (LDAP/NIS direct) does not — users would be refused.
- `agent_auth` reads `admin-keys.json` on every reconcile (pure over the
  state dir); only `choose` writes it and only on a server.
- `a368b3bc` changes every server tmux tab: `PATH` now rides `new-session
  -e` (the same value `build_command` already gave the tmux client). Worth
  a look that fenced agents still resolve their CLI on a server.
- The daemon's `--agent-shim` path marks server mode in-process
  (`mark_server_process`) rather than through the environment, so nothing
  the shim starts inherits a marker.
- For P4/P5: new services go into `units.rs`/`names.rs` as the keeper did
  (`auth_account`, `keeper_unit`, `keeper_state_dir`, `keeper_socket`).
  P5's broker and auth-keeper are meant to run as the same `<slug>-auth`;
  `keeper::Peers` is the uid classifier to reuse.

### Needs the user

- **An offered key goes to every server user.** §5.4 has no per-user
  allowlist, and the user's choice is no access control: any server
  user's own unfenced process can fetch an offered key from the keeper.
  Add an admin allowlist per key?
- **A withdrawn key fails the opted-in user's next spawn** (with a note)
  instead of falling back to their own login silently. Keep?
- **Claude's one-time "use this API key?"** (#2360): pre-answer it per home
  (writes the key's last 20 characters into the home's `.claude.json`), or
  an `apiKeyHelper`, or leave the prompt?
- Remote/container agents (#2361) and Codex's key file (#2359).

### Gates (worktree, 2026-10-03, at `a368b3bc` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles) |
| `npm test -- --reporter=dot` | **700 files, 7089 tests**, all pass |
| `cargo test --workspace -q --no-fail-fast` | **3607 passed, 1 failed, 3 ignored**: the failure is the known flaky `codex_bind::tests::a_watched_tree_is_walked_only_after_a_change`; the src-tauri lib re-run alone: **3254 passed**, 0 failed, 3 ignored. src-gateway **86** (+8), src-core **99**, integration 169 |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3159 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` (rustc 1.97.1) | clean |
| `cargo clippy -p tabtivity --no-default-features --lib` / `-p app-serverd` (`-D warnings`) | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (the two shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh b9a0b16a..HEAD` | green (6 commits, 2148 added lines); the pre-commit hook on every commit (two fake-key false positives fixed before committing) |
| `git diff --check b9a0b16a HEAD` | clean |
| `npm run mobile:bundle` | not needed (no `mobile-web/` change) |
| `npm run backend:stale` | the open window predates the build — expected: branch `hosted` is not what the window runs |

## P3b review

*Written 2026-10-03 by the P3b reviewer. Range `b9a0b16a..b501d779`, read
in full (keeper, wire, gateway endpoints, units, helper, daemon side,
`agent_auth`, fence and Host-session injection, `tmux_local`, `launch_prep`,
the shim path, the browser panel, docs/TODO). Nothing run live, nothing as
root, no keeper/daemon/gateway against real state, ports or `/run`, no real
key.*

### What was checked

- **Keeper access control.** `SO_PEERCRED` is read per connection and a
  connection carries exactly one request, so it is per request; a passed
  fd keeps its connector's uid, which equals that user handing the key over
  (accepted). Classification runs at every request: `getpwuid_r` → the
  gateway's account by name, else `helper::check_account` over a fresh
  `getgrouplist` — `user-remove` (out of `<slug>-users`) ends access at the
  next request, no cache. root, uid < 1000, `nobody`, root-equivalent and
  `/proc`-group members are refused. The gateway can set/remove/list/status,
  never `get`; a user can `offered`/`get`, never `status`. `<cli>` is
  `[a-z0-9-]{1,32}` not starting with `-` (no traversal, no dots); unknown
  CLIs simply have no key. Key files `0600` via `write_atomic` in a `0700`
  dir with `UMask=0077`; a planted symlink dir is refused. No key in any
  reply to the gateway, any log line, any audit row (fixed error tokens).
  First fetch per (user, CLI) per keeper run is always audited (slot starts
  at 0); later ones at most every 10 min.
- **Socket/units.** `/run/<slug>` is `0755 root` (tmpfiles and the socket
  unit's `DirectoryMode`), the socket `0666 root` — nobody can squat it;
  the keeper service is `PrivateNetwork`, `AF_UNIX`, no capabilities.
- **Gateway endpoints.** `PUT`/`DELETE` need exact origin, then a routed
  admin; body ≤ 64 KiB, `deny_unknown_fields`, key validated and trimmed;
  `GET` returns `KeyStatus` only (never a key), `no-store`.
- **Delivery.** The key is fetched per spawn into `opts.env` only (both
  fence wraps → agent tabs and the shell shim; the Host session); never
  argv (tmux ≥ 3.2 copies it from the client's `0400` environment into the
  tab's own session environment; < 3.2 is the known #864 limit, behind
  `hidepid` on a server), never a launcher script or file, never sent to
  the frontend (spawn errors carry no key). Scope: the tab's tmux session
  environment and that pane's trailing shell hold it — the same user, who
  can fetch it from the keeper anyway; fenced agents see neither (`/run` is
  a fresh tmpfs, so no tmux socket and no keeper; own pid namespace).
- **Never both.** Removal, `oauthAccount` strip, restore on switch back and
  Bob/Alice separation as tested; desktop never has the choice file.
  Concurrent spawn during a switch: the per-spawn reconcile and
  `inject_env` read the choice separately (not under `keeper_lock`), so a
  spawn racing a switch can start once with a stale view — tolerated, the
  next reconcile corrects the home.
- **`a368b3bc`.** Server-only (`is_server()`), `or_insert` (a caller's PATH
  wins), value is `effective_path()` — the shims, the CLI installs (both
  read-only in the fence), the user's own home bin dirs, then the daemon's
  PATH: the desktop window's own order, no `.`, no project path. The PATH
  is applied after the fence wrap, so the fence's command resolution is
  unchanged.
- **Shims on a server.** `<state>/bin`, user-owned, mounted read-only into
  every fence (and the whole state dir is masked), so no fenced agent can
  rewrite one; `--agent-shim` marks server mode before anything asks
  `is_server`.
- Desktop unchanged apart from finding 1 (fixed); i18n 18 keys × 5;
  UntestedTag rows `server.agentKeys`, `agents.adminKey`; TODO #2359–#2363
  accurate (#2362's "no keeper loop in the daemon" verified).

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **medium** (desktop regression) | `tmux_local::SECRET_ENV` gained `ANTHROPIC_API_KEY`/`GEMINI_API_KEY`/`MISTRAL_API_KEY`, and every tab sets each secret's slot in the tmux server's **global** `update-environment`. On a desktop that is the user's own default tmux server: every attach — of the user's own sessions and of every Tabtivity tab — then copies the key from the attaching client or marks it removed, so a key the user's tmux had from its founding shell vanished from new windows and from Claude/Gemini/Vibe agent tabs of a window launched without it. | fixed `9ea132d2`: a vendor key's slot is claimed only on the app's own tmux server (`-L`, a server's) or by a tab carrying that variable; test `a_vendor_key_slot_is_claimed_on_the_users_own_tmux_only_by_a_tab_carrying_it` |
| 2 | **medium** (login data loss) | `beside_admin_key` removed a login file a tab wrote even when the keeper could not say whether it held the admin's key (keeper down, key withdrawn) — a pre-switch tab's rotated refresh token was deleted unadopted, so switching back restored a dead login. | fixed `c589fa71`: such a file stays in the home until it can be told (no new spawn runs beside it: the same keeper answer fails `inject_env`); test extended (Both and Adopt/Place passes) |
| 3 | **high** (server, pre-existing since P3, found checking the shim path) | Where Landlock scopes abstract sockets the fence execs `<running binary> --fence-scope <bwrap> …`; on a server that binary is `<slug>-serverd`, whose `main` answered "unknown argument" — every fenced agent tab and typed CLI failed on such a kernel (≥ 6.12-class Landlock ABI). | fixed `a1cb2c88`: `daemon::main` handles the verb first, `args_os`, environment untouched; test pins the launcher's verb to the daemon's |
| 4 | low | Debian's `/etc/profile` resets `PATH` in the login shell tmux starts for a shell tab, so the shims (and `a368b3bc`'s PATH) are lost there: a typed CLI is not found or runs the user's own copy unfenced, keyless — no new exposure (same as an absolute path), but the shim's promise breaks; desktop too. | open → **#2364** |
| 5 | low | A switch-back leaves `ANTHROPIC_API_KEY` in the environment of panes started while on the admin's key (their tmux session env, the trailing shell); a CLI typed there goes through the shim, which keeps the inherited variable — Claude then sees both the key and the restored login. | open (judgment: same user, rare; stripping a non-chosen CLI's variable would also strip a user's own key) |
| 6 | low | The keeper serves 32 connections at once, each held up to 5 s; a local user can keep it busy and fail other users' spawns (no per-uid cap). | open (judgment: local DoS only, journal shows it; a per-uid cap is a small follow-up if wanted) |
| 7 | low | `holds_admin_key` compares against the *current* key: after the admin rotates it, a Vibe `.vibe/.env` that saved the *old* admin key reads as "not the key" and is adopted as the user's own login. | open (only Vibe saves a key into its login file; the old key is revoked at rotation per §5.4) |
| 8 | info | A `holds_admin_key` comparison is a keeper `get` and so audits as "delivered" (the panel's "used lately by" can name a user whose reconcile only compared). | open (accepted: only users on the key ever compare) |
| 9 | info | `tabtivity --serverd` (the desktop binary as daemon, a dev route) writes shims naming the desktop binary, whose `--agent-shim` is not server mode — no key there. Production runs `<slug>-serverd`. | open (dev route only) |

### Judgment calls left to the user

- The "Needs the user" list of § P3b stands (offer to every user, failing
  spawn on withdraw, Claude's first-use prompt, remote/container, Codex).
- Findings 5–7: accepted as above unless you want them closed.

### Gates (worktree, 2026-10-03, at `a1cb2c88` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **700 files, 7089 tests**, all pass |
| `cargo test --workspace -q --no-fail-fast` | **3610 passed, 0 failed, 3 ignored** (src-tauri lib 3256, src-gateway 86, src-core 99; +2 new tests; the known flakies passed this run) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3161 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` (rustc 1.97.1), `-p tabtivity --no-default-features --lib`, `-p app-serverd` | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (RC/AR shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh b501d779..HEAD` | green (4 commits, 6 paths, 0 binaries) |
| `git diff --check b501d779 HEAD` | clean |
| `npm run backend:stale` | not run against the window: branch `hosted` is not what it runs |

## P3b decisions

*Written 2026-10-03 by the P3b-decisions agent. Base `00f1f3fc` (P3b and
its review). Implements the user's decisions of 2026-10-03 on § P3b's
"Needs the user" and review findings 6–8. Nothing run on a server, nothing
as root, no daemon, gateway or keeper against a real state dir, port or
`/run`, no real API key, no container run: the keeper and the daemon's
helper socket ran only in tests on temp sockets (fake keepers, injected uid
classifier). Rationale, as built: [`context/server_gateway.md`](context/server_gateway.md)
§ Admin-provided API keys.*

### Commits

| Commit | Content |
|---|---|
| `e9f852ac` | Keeper + gateway: per-key user list (`meta.json` `users`, empty for a new key; kept on replace, forgotten on withdraw); `offered`/`get` only for listed users (`no-key` otherwise — indistinguishable from none); `Request::Users` (gateway only) with one audit row per user added/removed (`agent-key-user-add`/`-remove`, resource `<cli>/<user>`); `Request::Fingerprints` (any server user): length + SHA-256 of the current key and the last 32 replaced/withdrawn ones (`<cli>/previous.json`, never a key); `keys_wire::holds_any`; per-uid cap 4 connections (`PerUid`, counted at accept by `SO_PEERCRED`) and a 2 s deadline (was 5 s); gateway `PUT /gateway/v1/agent-keys/{cli}/users` (admin, exact origin, accounts of its table only) and `accounts` in the GET; isolation script: a user's `users` request is refused. |
| `cced6cfc` | Daemon: `agent_keys::prepare_spawn` (was `inject_env`): Gemini/Vibe as before; **Claude (`HELPER_CLIS`) gets nothing in its environment** — the spawn checks `offered` (a withdrawn/unlisted key fails the start) and returns the helper dir, which the Linux fence binds read-only after the state mask (`agent_fence::bind_read_only_last`); `sync_helper_settings` (from `agent_auth`'s place step: every spawn and `choose`) writes/removes Claude's `apiKeyHelper` in Tabtivity's agent homes; `serve_helpers` (daemon `main`) answers `<state>/key-helper/claude.sock` by asking the keeper per call; `--key-helper <socket>` verb first in both binaries' `main`; `container_env` + `sandbox::is_secret_exec_env` covers every key variable (`key_envs`); `holds_admin_key` by fingerprints (findings 7, 8). |
| `c4f3c3ce` | Browser: the admin card's user list (Remove `<user>`, a `Dropdown` over the gateway's accounts + Allow), "nobody may use it yet"; Manage CLIs texts (withdrawn *or taken off its list*; no "answer Yes" for Claude); i18n ×5 (6 new keys, 3 changed); UntestedTag rows `server.agentKeys.users`, `agents.adminKey.helper` (and `agents.adminKey`'s text). |
| `f8687ba0` | Docs: plan §5.4 / P3b / Q2, context file, `DOCUMENTATION.md` § Hosted server: the administrator's agent API keys, file maps, TODO #2359 (decided no), #2360 (Claude now via helper), #2361 (containers done, remote decided no), new #2365 (live run of the decisions). |
| the commit after | this section. |

### Design

- **Allowlist (decision 1).** The list lives with the key in the keeper's
  `0700` state (`meta.json` `0600`), set only by the gateway's uid. Default
  for a new key: **nobody** — the admin names every user (an explicit
  selection; offering a key never silently reaches every account). Replacing
  the key keeps the list; withdrawing forgets it (a re-offer starts empty
  again). For an unlisted user the keeper answers exactly as if no key
  existed, so Manage CLIs shows no switch and a user removed from the list
  fails their next spawn with the withdrawn message, which now names both
  causes (decision 2).
- **Claude through `apiKeyHelper` (decision 3), and how it crosses the
  fence.** The fence mounts a tmpfs on `/run` (no keeper) and masks the
  whole state dir. So the *daemon* serves the key: one socket per helper
  CLI, `<state>/key-helper/claude.sock` (`0600`, dir `0700`, same-uid only
  by `SO_PEERCRED`, which the kernel maps back out of the fence's user
  namespace). A chosen Claude spawn gets **that one directory** bound
  read-only at its own path, after the state mask; no other fence (another
  CLI, a container) sees it. The agent home's `.claude/settings.json` gets
  `apiKeyHelper` = a POSIX `sh` line that execs `<slug>-serverd --key-helper
  <socket>` (or, in a container, prints `<PREFIX>ADMIN_KEY_SECRET`). The
  daemon answers each call only if the user still chose Claude and the
  keeper still delivers to that uid — so nothing a fenced process can reuse
  goes beyond "this user's chosen Claude may have the key", and a withdraw
  or list removal also stops a *running* Claude at its next helper call.
  **Why per CLI, not per spawn:** a server's tmux tabs outlive a daemon
  restart and Claude re-runs the helper periodically; a per-spawn listener
  would die with the daemon, whereas the bound *directory* shows the
  restarted daemon's fresh socket. Claude Code's documented behaviour this
  relies on (from the docs, not verified live): `apiKeyHelper` in user
  settings is run with `/bin/sh`, its stdout is the key, it is re-run after
  5 minutes by default or on a 401 (`CLAUDE_CODE_API_KEY_HELPER_TTL_MS`
  overrides; not set), and it ranks below `ANTHROPIC_API_KEY` but above an
  OAuth login (so "never both" still removes the login). **No env fallback
  kept** for Claude: if the live run shows otherwise, removing `"claude"`
  from `agent_keys::HELPER_CLIS` restores the variable path unchanged.
  Switching back removes the setting (only a value that is ours; a user's
  own helper is never touched).
- **Containers (decision 4).** `sandbox::wrap_pty_options_docker` calls
  `container_env`: Gemini/Vibe their variable, Claude
  `<PREFIX>ADMIN_KEY_SECRET` (its helper prints it there — the container
  shares the scope home's settings). Every such name rides the `docker
  exec` argv bare (`-e NAME`); the value is only in the docker client's
  environment. Not in the image, the container's create-time config, a
  volume or `docker inspect`. Residual: the exec'd agent's environment
  inside the container (as on the host) and the docker client's environ
  (`0400`, same uid). The `SECRET` in the name keeps
  `brand::Pair::export_both` from making a legacy twin (which would ride
  the argv by value — tested). Only container **agent tabs**: a `claude`
  typed into a container shell gets nothing. Remote agents and Codex:
  decided no (#2359, #2361).
- **Fair share (finding 6).** 32 connections, ≤ 4 per caller uid, 2 s per
  exchange; over a cap the connection is closed unanswered.
- **Earlier keys (findings 7, 8).** Fingerprints instead of a `get`: any
  server user may ask (a SHA-256 of a high-entropy key calls no provider);
  the daemon scans the file (≤ 256 KiB, sliding window per known length).
  A rotated *or withdrawn* key in a Vibe `.env` is recognised and never
  adopted; the comparison is no longer audited as a delivery.

### Live steps on a real server (after § P3b's; TODO #2365)

1. Install as § P3b steps 1–2 (Alice admin, Bob user). Check `ls -l
   /usr/…/tabtivity-serverd` is outside `$HOME` (the fence hides the home;
   the helper runs that binary inside the fence).
2. Alice: Agent credentials → Claude → Save key → the card says "nobody may
   use it yet". Bob's Manage CLIs shows no "Use the administrator's key".
   As Bob: `printf '{"op":"get","cli":"claude"}\n' | nc -U -N
   /run/tabtivity/auth.sock` → `{"ok":false,"error":"no-key"}`.
3. Alice picks bob → **Allow** → "may use it: bob". `sudo tail -2
   /var/lib/tabtivity-auth/audit.jsonl` → `agent-key-user-add`, user alice,
   resource `claude/bob`; no key.
4. Bob → Use the administrator's key. `grep -h apiKeyHelper
   ~/.local/share/tabtivity-server/agent-homes/*/.claude/settings.json` →
   the `--key-helper …/key-helper/claude.sock` line; `ls -la
   ~/.local/share/tabtivity-server/key-helper` → `drwx------`, `claude.sock`
   `srw-------`.
5. Bob opens a Claude agent tab: **no API-key question**; `/status` names
   the API key from `apiKeyHelper`; a prompt is answered. In a Bash tool
   call: `printenv ANTHROPIC_API_KEY` → nothing; `ls
   ~/.local/share/tabtivity-server` → only `key-helper`. Outside: `grep -l
   "<the key's last 16 characters>" -r ~/.local/share/tabtivity-server
   ~/tabtivity-server` → none (`.claude.json` included); `sudo grep -l
   "<same>" /proc/*/cmdline /proc/*/environ` → none.
6. The same in a shell tab (`claude` typed), the root console's Host
   session, and an agent tab of a project with its container on (docker on
   the server): each runs on the key with no question; `docker inspect
   <container>` and `ps -o args -C docker` show the variable's name at most.
7. Restart Bob's daemon (`sudo systemctl restart` its `tabtivity-serverd@`
   service instance for `bob`); Bob's running
   Claude still answers 10 minutes later (its helper reaches the new
   socket).
8. Alice → **Remove bob**. Bob's row: "no longer offered to you (withdrawn,
   or you were taken off its list)"; a new Claude tab fails with that
   message; the running one fails at its next helper call (≤ ~5 min) with
   "the administrator no longer offers you this API key …". Audit:
   `agent-key-user-remove claude/bob`.
9. Bob → **Use my own login**: the `apiKeyHelper` line is gone from every
   home's settings, his login is back, a new tab runs on it.
10. Rotation (finding 7): offer a Vibe key to Bob, Bob uses it, let Vibe
    save a key into a home's `.vibe/.env` (or put the key there by hand as
    its `MISTRAL_API_KEY` line), Alice replaces the key; after the next spawn
    `~/.local/share/tabtivity-server/agent-auth/vibe/` holds no old key, and
    the keeper's audit has no `agent-key-delivered` row from that check.
11. Fair share (finding 6): as Bob `for i in $(seq 10); do nc -U
    /run/tabtivity/auth.sock & done` (idle); at once as Alice's daemon a
    spawn still succeeds; Bob's extra connections close at once, the four
    held ones after 2 s.
12. `sudo scripts/server-isolation-test.sh alice bob`: the keeper section
    passes (now also: a user's `users` request is refused).

### Gates (worktree, 2026-10-03, at `f8687ba0`, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles) |
| `npm test -- --reporter=dot` | **700 files, 7090 tests**, all pass (+1) |
| `cargo test --workspace -q --no-fail-fast` | **3620 passed, 0 failed, 3 ignored** (src-tauri lib 3262 (+6), src-gateway 90 (+4), src-core 99; the known flakies passed this run) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3167 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` (rustc 1.97.1), `-p tabtivity --no-default-features --lib`, `-p app-serverd` | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (RC/AR shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 00f1f3fc..HEAD` | green (4 commits, 27 paths, 0 binaries; the handoff commit by its pre-commit hook); four false positives (a vendor variable `=` value in a test and in the live steps, a shell line in the context file, a unit instance name read as an email) reworded before committing |
| `git diff --check 00f1f3fc HEAD` | clean |
| `npm run mobile:bundle` | not needed (no `mobile-web/` change) |
| `npm run backend:stale` | not run against the window: branch `hosted` is not what it runs |

### Needs the user

- **A running Claude loses the key within minutes** of a withdraw or list
  removal (its helper asks the keeper each time), while Gemini/Vibe agents
  keep it until they end. Decision 2 asked only for the next start to fail;
  this is stricter for Claude. Keep, or pin the helper's answer per spawn?
- **Claude's `apiKeyHelper` behaviour is from the docs**, not a run
  (#2365): if `/status` or the first start shows otherwise, drop `claude`
  from `HELPER_CLIS` to return to the environment variable (and its prompt).
- **Re-offering a withdrawn key forgets its list** (explicit selection
  again). Keep the list across a withdraw instead?
- Open from § P3b review and unchanged: #2362 (daemon start-up), #2364
  (Debian `/etc/profile` PATH), finding 5 (env of panes after switch-back,
  now only Gemini/Vibe), finding 9 (dev route).

## P3b decisions review

*Written 2026-10-03 by the P3b-decisions reviewer. Range
`00f1f3fc..9129792b` read in full (keeper, wire, gateway endpoint, daemon
`agent_keys`, fence bind, `agent_auth` hook-in, `sandbox` container path,
both binaries' `--key-helper` verb, the panel, i18n, UntestedTags,
docs/TODO). Nothing run live, nothing as root, no keeper/daemon/gateway
against real state, ports or `/run`, no real key, no container.*

### What was checked

- **Helper socket through the fence.** `<state>/key-helper/claude.sock`
  is `0600` in a `0700` dir and the daemon also refuses any peer whose
  `SO_PEERCRED` uid is not its own. Every fence masks the whole state dir
  (`private_state_paths` starts with it); `prepare_spawn` returns the dir
  only for a helper CLI the user chose *and* the keeper still offers, and
  only `wrap_pty_options_bwrap` binds it (`--ro-bind`, after the mask) —
  agent tabs and the shell shim; `one_shot_command` (push preflight) and
  every other CLI's fence get nothing, nor does a container (state dir not
  mounted). Read-only: the fenced Claude can connect (unix `connect` needs
  no writable mount) but cannot unlink or replace the socket. A pathname
  socket, so the Landlock abstract-socket scope does not apply. So the
  reachable set is: anything inside a chosen Claude's fence (its tools,
  the project's build scripts it runs) and the user's own unfenced
  processes (who can ask the keeper directly anyway) — the same set that
  could read `ANTHROPIC_API_KEY` under the P3b env design. Other projects'
  fenced agents get it only if they are Claude, which the user chose for
  every project.
- **`.claude/settings.json`.** Written only through `HomeFile` (no symlink
  following, atomic) in Tabtivity's agent homes from `agent_auth`'s place
  step; a merge (other keys kept), removal only of a value that is ours
  (`--key-helper` and `<PREFIX>ADMIN_KEY_SECRET` both in it); off with no
  file → nothing created. `agent_global` merges the same file by fragment
  and unmerges only its own values, so neither undoes the other. An agent
  rewriting the entry is harmless (it is reset at the next spawn and only
  a chosen Claude's fence reaches the socket). Found: findings 1, 2.
- **Containers.** Only `docker exec`'s client environment holds the value;
  the argv names the variable (`is_secret_exec_env` covers `key_envs()`,
  tested); a container tab (`cmd == "docker"`) skips the tmux wrap, so no
  launcher script or `-e NAME=value`; nothing in the create-time config,
  image, volume or `docker inspect`; `SECRET` in the name stops a legacy
  twin (tested). Residual as documented (the exec'd agent's environment
  in the container, root on the host).
- **Keeper.** Per-uid cap from `SO_PEERCRED` at accept (the request cannot
  claim a uid); `UidSlot`/permit dropped on every path (task end, timeout
  drop, panic unwind, cap refusal). List stored in `meta.json` via
  `write_atomic` `0600` under the write lock; KEY written before META and
  `meta_of` requires the key file, so a crash between them never carries
  a withdrawn key's list over (a new key still starts empty). Fingerprints
  (SHA-256 + length; fine for high-entropy keys) in `previous.json`
  `0600`, deduplicated, capped at 32. Found: findings 3, 5, 6.
- **Running Claude after withdraw/list removal.** Claude caches the
  helper's answer (5 min by default, per its docs) and re-runs it; every
  call goes daemon → keeper `get`, so the next one after a withdraw, list
  removal *or the user's own switch-back* answers `no-key`/`not-chosen`:
  exit 1, one stderr line naming the way back, nothing on stdout. No loop
  of its own; Claude's retries are bounded by the helper cap (finding 4)
  and the keeper's per-uid cap; `no-key` is not logged or audited.
- Desktop: unchanged apart from `sync_helper_settings` reading each
  home's `.claude/settings.json` once per place step (returns at once
  without our marker) and the inert `--key-helper` verb. i18n: 6 new keys
  and 3 changed, in all 5 languages. UntestedTags `server.agentKeys.users`
  and `agents.adminKey.helper` registered and rendered. TODO #2359–#2361,
  #2365 accurate.

### Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **medium** (data loss) | `sync_helper_settings` parsed `.claude/settings.json` with `unwrap_or({})`: a file that did not parse (hand-edited, or read half-written while Claude saved it) was rewritten as `{"apiKeyHelper": …}`, dropping every other setting (model, permissions, Tabtivity's own hooks). | fixed `42ef3e18`: left alone (as `agent_global` does); an empty file counts as fresh; test `an_unreadable_settings_file_or_an_unknown_binary_leaves_the_setting_alone` |
| 2 | low–medium | The helper names `current_exe()`, which after a package update replaced the running daemon reads `<path> (deleted)`: the next place step rewrote every home's helper to that non-existent path, failing every Claude helper call until the daemon restarted. With no exe at all while on, the helper was *removed*. | fixed `42ef3e18`: the path without ` (deleted)` (the new binary answers the same verb); unknown → setting left as is; test `a_replaced_binary_is_named_by_its_path` |
| 3 | low | The keeper closes a connection over its per-uid cap (4) unanswered, and the daemon failed at once — a burst of one user's own traffic (several tabs opening: reconcile fingerprints + `offered` per spawn + each new Claude's helper `get`) could fail a start with an opaque EOF, more so where NSS is slow. | fixed `42ef3e18`: the daemon's requests (all reads) are re-sent up to 3 times, 150/300/450 ms apart, only when closed unanswered (connect errors and timeouts fail at once); test `a_request_the_keeper_turned_away_at_its_cap_is_sent_again` |
| 4 | low | The helper socket spawned a thread per connection, unbounded; anything in a chosen Claude's fence could flood the user's daemon with threads (and each one a keeper call). | fixed `42ef3e18`: at most 8 calls in flight, more closed unanswered; test `helper_calls_in_flight_are_capped_and_given_back` |
| 5 | low | `user-remove` leaves the name on a key's list; the panel sends the whole list back on every Allow/Remove, and the gateway refused any list naming a non-account → every edit of that key failed `unknown_user` until the stale name was removed first. | fixed `5754ed20`: a name already on the list is accepted (one neither an account nor listed still 400); gateway test extended |
| 6 | low | Names of removed accounts are never pruned from key lists: re-adding the same account (`user-add` of the kept Unix account) restores its access to the key without the admin choosing again. Visible in the panel meanwhile (with a Remove button). | open (judgment: pruning needs a helper→keeper or gateway-reload→keeper path; the keeper refuses a removed user anyway) |
| 7 | low (text) | Manage CLIs help for Claude still names `{env}` = `ANTHROPIC_API_KEY` (no longer used for Claude) and says "tabs already running keep what they started with" — a running Claude loses the key at its next helper call after a withdraw, list removal *and* the user's own switch-back (`not-chosen`). | open (judgment with the "Needs the user" item on running Claude; the text follows whatever is decided) |
| 8 | info | Any fenced agent in the same scope (Codex, Gemini …) shares the home and can write `.claude/settings.json` hooks that then run inside the next chosen Claude's fence, which reaches the helper. | open (not new: under the env design such a hook saw `ANTHROPIC_API_KEY`; the home is the user's agents' shared space) |
| 9 | info | `Fingerprints` answers any server user, listed or not: it reveals that a CLI has a key (and its length, and rotations) to users not on its list, against "indistinguishable from none". No key material. | open (judgment: limit to listed users, at the cost of not recognising a key after one's removal from the list) |
| 10 | info | Keeper deadline is now 2 s; the exchange includes NSS (`getgrouplist`), which with sssd on a cold cache can take longer. The daemon's read timeout was 3 s already. | open (watch in the live run) |
| 11 | info | A user's own `apiKeyHelper` in the Tabtivity-wide layer (`agent-global`, possibly imported from `~/.claude/settings.json`) and ours alternate per spawn while Claude is on the admin's key. | open (contradictory setup, edge) |

### Gates (worktree, 2026-10-03, at `5754ed20` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **700 files, 7090 tests**, all pass |
| `cargo test --workspace -q --no-fail-fast` | **3624 passed, 0 failed, 3 ignored** (+4: src-tauri lib `agent_keys`; the gateway test extended; the known flakies passed this run) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3172 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` (rustc 1.97.1), `-p tabtivity --no-default-features --lib`, `-p app-serverd` | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (RC/AR shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 9129792b..HEAD` | green |
| `git diff --check` | clean |
| `npm run backend:stale` | not run against the window: branch `hosted` is not what it runs |

### Needs the user

- Finding 6 (prune removed accounts from key lists?), finding 7 together
  with § P3b decisions' "running Claude loses the key" item (should a
  switch-back also stop a running Claude, and the help text follow),
  finding 9 (fingerprints only for listed users?).
- Everything in § P3b decisions "Needs the user" stands.

## P4

*Written 2026-10-03 by the P4 agent. Base `a4c00c02` (P0–P3b and their
reviews). Plan §10 P4 — P4a viewer shares, P4c calendar and to-do sharing,
P4b editor shares with the §6.5 gates — all three built. Nothing run on a
server, nothing as root, no hub, calendar service, daemon or gateway against
a real state dir, port, `/srv` or `/run`: both services ran only in tests on
temp sockets with injected uid classifiers, the daemon side against them;
ACL tests name this process's own uid (an unmapped uid is EINVAL inside the
fence's user namespace). Rationale, as built:
[`context/sharing.md`](context/sharing.md).*

### Commits

| Commit | Content |
|---|---|
| `9a210685` | Gateway crate: `hub_wire.rs` (protocol, ref rules), `acl.rs` (POSIX ACLs straight to the xattrs), `hub.rs` (+ tests: `<slug>-hub` — create, grant/revoke by named ACL, delete into `.deleted/` with a 30-day tombstone, list + presence, bundle pushes checked before any byte and any ref move, root-only `forget`); `policy.features.project_sharing`; units `<slug>-hub.socket`/`.service`; `install` adds `<slug>-hub`, `/srv/<slug>` (root 0755), `/srv/<slug>/shared` (hub 0711), enables the socket; `user-remove` runs `<slug>-gateway hub-forget`; subcommands `hub`, `hub-forget`. |
| `696522af` | Daemon: `services::server::share` (+ tests against the real hub), `commands/share.rs` (`share_list/_create/_grant/_revoke/_delete/_add/_push/_fetch/_presence`, core), the fence's tmpfs over the shared root with the scope's own hub bound back (both fence wraps), `git_command_in` treats `clone` like `init` (no common-dir pin) and finds the subcommand after `-c` pairs; `ServerSharing.tsx` + `SharePresence` (WebShell), the admin's "Sharing projects" toggle; i18n ×5 (31 keys); UntestedTag `server.sharing`; app-gateway as a dev-dependency of src-tauri. |
| `b81cd608` | Gateway crate: `cal_wire.rs` (protocol, `clean_record`), `calendars.rs` (+ tests: `<slug>-calendar` as `<slug>-cal`, a JSON file per calendar, per-part roles, per-record CAS, `wait`); units, install step, subcommand `calendar`. |
| `0ab3ab6d` | Daemon: `services::server::shared_calendar` (+ tests against the real service: the P4c exit), `commands/shared_calendar.rs` (`shared_calendar_list/_share/_grant/_revoke/_unshare/_wait`), `calendar.rs`'s commands merge and route shared records, `refuses_shared_rows` for agents' proposals, `strip_shared` for whole-document saves; `ServerCalendarSharing.tsx` + `SharedCalendarWatch` (WebShell); i18n ×5 (15 keys); UntestedTag `server.calendarSharing`. |
| `0692dc21` | P4b gates: hookless + strict sanitizing git in every shared project (`sanitize_repo_git_config_strict`, `refusing_command`), `require_hook_trust` asks nothing there; gate 2 (`share::unreviewed`, `review_merge`/`merge_in`, `pending_review`/`accept_in`, `spawn_gate` in the fence wrap and the container wrap, push refused while unreviewed); `share_review/_merge/_pending/_accept`; `exec_trust` test for gate 3; `ShareTools` UI; i18n ×5 (9 keys); UntestedTag `server.sharing.review`. |
| `a98fce2f` | `scripts/server-isolation-test.sh`: the hub section (non-member can't list the root or read a hub, can't grant himself; viewer reads but can't write config/plant hooks/push; editor can't move main, another's branch or a tag, can't write the hub; revoke → EACCES and gone from the list; non-server account refused) and the calendar section (store unreadable; non-member get refused; viewer reads without the mail link, can't write; revoke stops the next read; take-back). Both make one throwaway share/calendar and take it back. |
| `591aabf3` | Docs: plan §10 P4, `context/sharing.md` + AGENTS.md entry, the host-channel inventory rows, file maps, TODO Z.5 #2366–#2373, `DOCUMENTATION.md` § Hosted server: sharing projects and calendars. |
| `892dee3d` | The daemon reads the hub's answer after an upload the hub refused (EPIPE otherwise hid the reason); `backend-stale.sh` watches `cal_wire.rs`. |
| the commit after | this section. |

### Design (short; the rest is in the context file)

- **By uid, nothing else (§4.3).** Two new system accounts and sockets beside
  the key keeper: `<slug>-hub` on `/run/<slug>/hub.sock` and `<slug>-cal` on
  `/run/<slug>/calendar.sock`, both `0666 root` (nobody squats them), both
  classifying callers with the helper's account rule (`hub::HubPeers`, reused
  by the calendar service), both hidden from fences by the `/run` tmpfs.
  Requests name share/calendar ids; no request of one user reaches another's
  daemon.
- **Projects.** A bare hub per share, made by the hub (`--template=`: no
  hooks); read access is named-user ACLs (`r-X` + default ACL; root `0711`);
  writes only by the hub. Pushes are bundles: role/ref rules before a byte is
  read, `bundle verify`/`unbundle`, CAS on old values, fast-forward unless
  forced, one `update-ref` transaction. Members read by path with
  `safe.directory` pinned to the exact hub; clone-to-add is `--no-local`
  (another uid's object files are never hardlinked) through the import path.
  The app's folder is excluded in every repo and a push carrying it refused.
  The fence shows only the scope's own hub.
- **Editor gates (§6.5).** Gate 1: hooked verbs run hookless and config
  sanitizing fails closed in every project of the user's share map. Gate 2:
  an agent-facing change is unreviewed when it is in HEAD, reachable from the
  hub's refs and behind no reviewed mark; then every agent start (fence and
  container) and every push of the project is refused until a review (a merge
  through the app shows it first, bound to its digest; a clone or terminal
  merge is accepted in the panel). Gate 3: `exec_trust` is per state dir and
  content-bound (test).
- **Calendars.** Sharing moves a calendar into `<slug>-calendar` (put back if
  refused); `calendar_load` merges `shared:<id>` calendars; edits go to the
  service with the record's `rev`; the service strips mail/file/event links,
  `project_id`, `caldav_*` on every way in; the owner's stripped links stay in
  her own state and on her cards; a long poll (`wait`) reloads open pages
  within one change; agents never see or write a shared calendar.
- **Switches.** New `policy.features.project_sharing` (default on; fail
  closed off): no new share or member. `calendar_sharing` off: nothing new
  opened, incoming calendars hidden (owners keep theirs); `calendar`/`todo`
  off close that part. Data never deleted.

### Deviations from the plan (each in the context file)

- Share rows, ref rules and presence live in the hub, not the gateway
  database; calendar ACLs in the calendar service (as the keeper's lists).
- Hub `config`/`hooks/` are the hub account's, read-only to members — not
  root-owned (the hub creates hubs at run time without root).
- The calendar store is a JSON file per calendar, not SQLite.
- "Hooked verbs refused in shared clones" is built as "run hookless" (Commit
  and Push still work; no hook ever runs and no trust is asked).
- The default calendar, CalDAV calendars and subscriptions are not shareable.

### Done / deferred

Done: every bullet of P4a, P4b and P4c, the P4c exit as automated tests, the
§11 sharing tests (viewer can't push; editor can't move another's refs or
main; revoking stops the next fetch — EACCES, live only; hub config/hooks
unwritable — live only; `.tabtivity/` never reaches a commit; one scope's
fence can't read another's hub — args pinned, live only) and calendar tests
(non-member and viewer refused; concurrent edits converge by revision; links
never reach the service; agent writes refused; switches refuse without
touching data). Deferred (TODO Z.5): #2366 the live run; #2367 presence chip
on the pill and "whose" on busy state; #2368 an agent's push through a proxy
(the `git_push` MCP tool for shared projects); #2369 shared calendars in the
headless phone views and no-window reminders; #2370 a shared list's own board
columns and ranks (a drag moves the column only); #2371 per-author trust
(decision); #2372 hub gc and quotas; #2373 the greyed state on the project
pill. Not touched: #2339 (root MCP in the daemon — agent calendar tools do not
run on a server yet), P5's pair mode / worktrees.

### Live steps on a real server (after § P3's, § P3 part 2's, § P3b's)

Three accounts: alice (admin), bob, carol; Alice has a git project with a
commit, a `CLAUDE.md` and a `.git/hooks/pre-commit` that writes a marker file.

1. Build and install as in § P3 step 1 / § P3 part 2 step 1 (the hub and the
   calendar service are in `tabtivity-gateway`). `sudo …/tabtivity-admin-helper
   --dry-run install …` lists `useradd --system … tabtivity-hub` and
   `… tabtivity-cal`, `directory /srv/tabtivity (755, root)`,
   `directory /srv/tabtivity/shared (711, tabtivity-hub)`, `systemctl enable
   --now tabtivity-hub.socket` and `tabtivity-calendar.socket`; run it.
   `/srv` must be on a filesystem with POSIX ACLs (ext4/xfs default); install
   the `acl` package for `getfacl`.
2. Alice → Settings → Mobile → Server → **Shared projects** → choose the
   project → **Share**. As root: `getfacl /srv/tabtivity/shared/<id>.git` →
   `user:alice:r-x`, `default:user:alice:r-x`, `group::---`, `other::---`;
   no `hooks/`. Alice's repo: `.git/info/exclude` has `.tabtivity/`,
   `git remote -v` names `shared`. As bob: `ls /srv/tabtivity/shared` →
   Permission denied.
3. Alice adds **bob viewer** and **carol editor**; `getfacl` names both.
4. Bob → **Shared with you** → **Add to my projects**: the project appears in
   his list; the card says agent instructions are not reviewed (`CLAUDE.md`).
   Open a Claude tab in it → refused naming `CLAUDE.md`. **Review** → **I have
   reviewed these** → the agent starts; inside it `ls /srv/tabtivity/shared`
   shows only this project's hub. Bob commits and presses **Push** → refused
   (viewer).
5. Carol adds it, reviews, adds `.claude/settings.json`, commits, **Push** →
   "Pushed carol/main". Alice → **Fetch** → "carol/main: 1 new there" →
   **Merge carol/main** → the diff of `.claude/settings.json` is shown →
   **Merge after review** → merged.
6. Alice commits through the git bar: the `pre-commit` marker is **not**
   written and no hook-trust dialog appears (a shared project runs no hook).
   Put `[filter "x"]\n\tclean = …` into her `.git/config` and break the file's
   syntax: every git call in that project fails naming the config.
7. Carol pushes an `AGENTS.md` change; Alice in a shell tab: `git fetch
   shared && git merge shared/carol/main` → her next agent tab there is
   refused naming `AGENTS.md`, **Push** too; Review → accept → both work.
8. Bob opens the project: Alice's card shows "Open now: bob" (within four
   minutes).
9. Alice → **Revoke bob**: Bob's card turns grey "No longer shared with you";
   as bob `cat /srv/tabtivity/shared/<id>.git/HEAD` → Permission denied; his
   clone stays and still opens.
10. Alice → **Stop sharing**: Carol's card says "Deleted by its owner";
    `sudo ls /srv/tabtivity/shared/.deleted/` shows `<id>.<time>.git`.
11. Share a remote, a VM and a container project → each refused with its
    reason. Alice switches **Sharing projects** off in the admin policy → a new
    share is refused; an existing one still fetches.
12. Re-share to bob, then `sudo …/tabtivity-admin-helper user-remove bob` →
    `getfacl` of the hub no longer names bob.
13. **P4c exit.** Alice makes a calendar "Lab" with an event and a task made
    from a mail (mail chip) → **Shared calendars and to-do lists** → **Share**
    (confirm). Open it to **bob: events viewer** and **carol: to-dos editor**.
    Bob's calendar shows Lab's events read-only (an edit is refused); his board
    has no Lab task. Carol's board shows the task without the mail chip; she
    renames it → Alice's open calendar/board page shows the new title within
    seconds, without a reload. `sudo cat /var/lib/tabtivity-calendar/<id>.json`
    has neither the message id nor the subject; Alice's own card still shows
    the mail chip. **Revoke bob** → Bob's next calendar load has no Lab.
    **Stop sharing** → Lab is back in Alice's own calendar, mail chip
    included.
14. An event reminder on Lab fires on Alice's and Carol's pages
    independently; dismissing it on one does not dismiss it on the other.
15. Admin switches **Calendar and to-do sharing** off → Carol's view loses
    Lab, Alice keeps it; on again → back, nothing lost.
16. `sudo scripts/server-isolation-test.sh alice bob` (needs `nc`): the hub
    and calendar sections pass.

### Gotchas for the reviewer and P5

- **One uid in every test.** Hub and calendar tests answer as fixed names on
  per-account sockets over one store (`HubPeers` fakes); ACL entries are all
  this process's uid. What another uid can actually read is only proven by the
  isolation script on a server.
- **Calendar `wait` re-reads the store every second** besides the change
  notifier: the daemon tests run one service instance per account over one
  store, and the re-read is what wakes across instances (in production one
  instance; it also covers a restart).
- `git_command_in` asks `share::is_shared_dir` on every local git call in
  server mode (one small JSON read); the strict path uses `/bin/sh` for the
  refusing command (server only).
- The spawn gate fails closed: a shared repo the check cannot read blocks
  agents there (message names the error). `rev-list --ignore-missing` keeps a
  pruned reviewed mark from doing that.
- `share_add` clones with `--origin shared`; members fetch by path. With git
  2.53 `git fetch shared` from a terminal works without the pin (the transport
  does not check ownership; see the safe.directory test).
- The hub unbundles before the CAS/ref checks finish: refused pushes leave
  objects (#2372).
- `src-tauri` has `app-gateway` as a **dev-dependency** (the real hub and
  service in its tests); the gateway crate still depends on nothing of
  `src-tauri`.
- `hub_wire.rs` and `cal_wire.rs` join `wire.rs`/`policy.rs`/`keys_wire.rs`
  as files the daemon compiles by `#[path]` (`backend-stale.sh` watches them).
- Privacy check: test mail addresses use `example.invalid`.

### Needs the user

- **The gateway is not in the sharing loop** (deviation): share tables and
  ref rules live in the hub, calendar ACLs in the calendar service. Keep?
- **Hub files are the hub account's** (members `r-X`), not root-owned. Keep?
- **Commits in shared clones run hookless** rather than being refused. Keep?
- **Per-author trust** for the agent-facing review (#2371, Q9): today every
  change from another member is reviewed.
- The **default calendar** cannot be shared (new events land in it). Keep?
- The owner's mail/file links of shared tasks are kept on the owner's side
  (her cards and unshare) — the service never sees them. Keep?
- The new admin switch **Sharing projects** (`project_sharing`, default on).

### Gates (worktree, 2026-10-03, at `892dee3d`, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles) |
| `npm test -- --reporter=dot` | **702 files, 7097 tests**, all pass (+2 files, +7 tests) |
| `cargo test --workspace -q --no-fail-fast` | src-gateway **110** (+20), src-core **99**, integration **169**; src-tauri lib 3283 + 1 failed: the known flaky `codex_bind::tests::a_watched_tree_is_walked_only_after_a_change` — passed alone, and the lib re-run alone: **3284 passed**, 0 failed, 3 ignored (+22) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3189 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings`, `-p tabtivity --no-default-features --lib`, `-p app-serverd` | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (RC/AR shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh a4c00c02..HEAD` | green (and the pre-commit hook on every commit) |
| `git diff --check a4c00c02 HEAD` | clean |
| `npm run mobile:bundle` | not needed (no `mobile-web/` change) |
| `npm run backend:stale` | not run against the window: branch `hosted` is not what it runs |

## P4 review

*Written 2026-10-03 by the P4 reviewer, over `a4c00c02..8c1bb5a7`. Nothing
run on a server, as root, or against a real state dir, port, `/srv` or
`/run`; the isolation script and the admin helper were read, not run. Every
fix has a test that fails without it.*

### What was checked

- **Hub** (`hub.rs`, `hub_wire.rs`): uid on every request (`Forget` root
  only, before `user_of`); owner/editor/viewer rules for create, grant,
  revoke, delete, push, presence; push checked before a byte is read
  (`may_push`) and again under the share lock; `valid_ref` (heads/tags only,
  strict segments, no `..`, no symrefs), `HEAD` retargeting owner-only and
  `refs/heads/*` only; CAS on the snapshot plus old values in the one
  `update-ref --stdin` transaction; ff check; object type check. A bundle
  writes only a pack (no `hooks/`, `config`, `info/`, `alternates`); the
  hub's git runs with a cleared env, no system/global config,
  `hooksPath=/dev/null`, `fsmonitor=false`; members cannot write a hub. Per
  uid and overall connection caps, deadlines, the upload's `O_NOFOLLOW` file.
- **ACLs** (`acl.rs`): xattr encoding, default ACLs on every directory,
  mask recomputation (git's 0444/0666 creates keep a member at `r--`), the
  root `0711`, top-first revoke, the holding area (`0700`, no entries: a
  revoked member cannot reach it), symlinks skipped, the hub only touches
  its own files, root (`hub-forget`) only talks to the socket.
- **Member side** (`share.rs`, `commands/share.rs`): `--no-local
  --template=` clone, exact `safe.directory` pin, exclude + push refusal,
  the import path, the fence's tmpfs + own-hub bind in both wraps,
  remote/VM/container refusal.
- **Gates** (`git.rs`, `share.rs`, fence/container wraps, `agent_shim`):
  hookless verbs and strict sanitizing in shared dirs, `require_hook_trust`,
  gate 2's commit rule against every way a commit can arrive, the review
  digest, the spawn gate on fenced, container and shell-typed CLIs,
  `exec_trust` per state dir and content-bound.
- **Calendar service** (`calendars.rs`, `cal_wire.rs`, daemon side): uid
  auth, roles per part, switches, CAS, `wait`, caps, link stripping on
  share/put/columns, move-in/put-back, owner's kept links, per-viewer
  alarms, agent refusal, whole-document saves.
- **Isolation script** additions: what each assertion proves, run as root
  only through `runuser`, one throwaway share/calendar taken back.
- Desktop unchanged (`is_server()` gates every new path; `fence_args` and
  `spawn_gate` no-ops), switches, i18n ×5 (no new strings), UntestedTags,
  docs and TODO.

### Findings

| # | Sev | Finding | Status |
|---|---|---|---|
| 1 | High | **Gate 2 laundering.** "From the hub" was reachability from `refs/remotes/shared/*` only: after a terminal merge of a co-member's branch, she deletes or force-moves it at the hub (her own request), the next pruning app fetch (or a terminal fetch) drops the tracking ref, and the spawn gate passes on her unreviewed `AGENTS.md`. | Fixed `0cf8ab66`: the app fetch keeps moved-away tips under `refs/shared-seen/<oid>` (dropping those still reached), the check also reads the tracking refs' reflogs. Residual: a fetch/pull *by path* in a terminal plus deletion before any app fetch (documented). |
| 2 | High | **Evil merge invisible.** `diff-tree` lists nothing for a merge commit, so an agent-facing file changed only by a merge (matching neither parent) was never reported — a fresh clone of an owner's evil merge, or a terminal merge, started agents. | Fixed `0cf8ab66` (`diff-tree -c`). |
| 3 | Med | **Reviewed paths covered four CLIs.** Tabtivity also launches Antigravity, Kiro, Cline, Vibe, OpenCode, Droid, Copilot, and Claude/Codex read `CLAUDE.local.md`, `AGENTS.override.md`, `.agents/` skills. | Fixed `0cf8ab66` (`AGENT_PATHSPEC`, user docs, context). |
| 4 | Med | **A failed revoke could not be retried.** The table dropped the member before the ACL walk; when the walk failed, a second revoke answered `invalid` and the member kept read access by path. | Fixed `b9347cdc`: `revoking` list, retried at every request and by a second revoke; delete cuts those uids too. |
| 5 | Low | An unparsable `shares.json` loaded as empty and the next write replaced it (every share and every owner's revoke lost). | Fixed `b9347cdc`: refused instead. |
| 6 | Med | **Shared calendar lost on unshare.** Records allow ~2.5 GB per calendar but answers are capped at 16 MB, and unshare deleted the file before the answer was read: a big calendar, a lost answer or a failed write-back lost it. | Fixed `325df6a8` (12 MB cap on share/apply; unshare moves to `returned/` for 30 days) and `695a058a` (a failed write-back is kept in `<state>/shared-calendars-returned/`). |
| 7 | Med | **Calendar connection starvation.** One long poll per open page, 6 connections per uid / 64 overall: 6 pages starved the user's own edits; ~12 users with a few pages starved everyone. | Fixed `695a058a`: one wait per daemon, shared answer. |
| 8 | Low-Med | Stop sharing dropped the owner's link (and gate 2) while a member's terminal-merged change was unreviewed; re-sharing then failed on the old `shared` remote; a gone share hid its Review, leaving its agents refused for good. | Fixed `be283985` (link kept as `deleted` until reviewed; new share refused until then; a former hub's remote replaced; Review shown on gone rows). |
| 9 | Low | `share_add` registered the clone before writing its link; a failed write left an ungated ordinary project. | Fixed `35e6713c`. |
| 10 | Low | `calendar_replace_events` could write a shared calendar's records into `calendar.json`. | Fixed `23902ac1`. |
| 11 | — | Strict sanitizing's denylist is the desktop's; git's other program-naming keys (`merge.*.driver`, `remote.*.uploadpack`, `core.sshCommand`, `gpg.program`, …) are not on it. Not cross-user (no co-member can write a member's `.git/config`); a container turned on for a clone after sharing could. | Open, TODO #2374 (decision: strip/refuse/pin per key). |
| 12 | — | A review cut at 256 KB can be accepted after seeing only its start. | Open, TODO #2375 (decision). |
| 13 | — | Calendar service: no per-owner calendar count bound; each pending wait re-reads every calendar once a second. | Open, TODO #2376 (hub quotas are #2372). |
| 14 | — | The hub does not itself refuse commits carrying the app's folder (the check is the daemon's); in-tree session files are write-only copies, so nothing runs from them. A container can be turned on for a shared project after sharing. The root console's Host session (unfenced) has no spawn gate. A removed account keeps its ACL entry on hubs it *owns* (`forget` takes members only). | Judgment calls, left as built. |

### Gates (worktree, at `e83001a5`, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **702 files, 7098 tests** (+1), all pass |
| `cargo test --workspace -q --no-fail-fast` | src-gateway **113** (+3), src-core 99, integration 169, src-tauri lib **3289** (+5), 3 ignored — all pass. A later lib re-run (after `23902ac1`) had one failure, `brand_migration::compat::tests::the_old_send_command_runs_the_current_one_and_is_counted`, passing alone and in the next full lib run (3289/3289): load flake, untouched code. |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3194 + 1**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (unchanged) |
| clippy `--workspace --all-targets -D warnings`, `-p tabtivity --no-default-features --lib`, `-p app-serverd` | clean (rustc 1.97.1) |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green, the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh a4c00c02..HEAD` | green |
| `git diff --check a4c00c02 HEAD` | clean |

### Needs the user

- Everything in § P4 "Needs the user" stands. Add: TODO #2374 (which git
  config keys a shared project refuses) and #2375 (accepting a cut review).
- Live steps § P4 still apply; add to step 7: after the terminal merge,
  Carol deletes `carol/main` (an editor may delete her own branch through
  the hub) and Alice presses **Fetch** — the agent stays refused naming
  `AGENTS.md`. Add to step 10: Alice's own **Stop sharing** with such a
  merge unreviewed keeps the Review on her row; after it, **Share** works
  again on the same project.

## P5 (partial)

*Written 2026-10-03 by the P5 agent. Base `233b7330` (P0–P4, every
follow-up and review). Plan §10 P5, "options, each independent". Nothing run
on a server, nothing as root, no daemon, gateway, keeper, broker, hub or
calendar against a real state dir, port, `/srv` or `/run`; no real model
provider, identity provider, API key or token: the broker ran only against a
fake provider on loopback, the OIDC flow only against a fake provider on
loopback and a fixed RS256 vector (signed once with a throwaway key whose
private half was discarded). This section grows item by item; the list of
done and remaining items is at its end.*

### 1. The key broker (§5.4)

| Commit | Content |
|---|---|
| `3c38d6c4` | Gateway crate: `keys_wire` (`Request::Delivery/Budget/RenewToken/Usage`, `Offer.base_url`, `KeyStatus.broker/default_budget/budgets/usage`, `Reply.base_url/usage`, `BROKER_CLIS` (Claude only), `BROKER_PORT` 8739, `billed`, `month_of`); keeper: per-key delivery, budgets, per-user broker tokens (`<cli>/tokens.json`, minted at the first fetch; dropped on list removal, withdraw, delivery switch, renew), a user's own month; `broker.rs` (+ tests against a fake provider): `<slug>-gateway broker`, token → user (constant time), `Origin` refused, only messages/count_tokens/models forwarded, fixed header list, key swapped in, budget checked before forwarding (`403 permission_error`), usage metered from the answer (JSON or SSE, recorded on drop), 256/16 in flight, audit debounced; units `<slug>-keybroker.socket` (`127.0.0.1:8739`, held from boot) and `.service` (as `<slug>-auth`, hardened, network allowed); install enables the socket; gateway `PUT …/delivery`, `PUT …/budget`, `POST …/renew-token`. |
| `87d4e713` | Daemon: a brokered Claude spawn gets `ANTHROPIC_BASE_URL` (checked to be loopback http with the CLI's path), the helper hands out the token where it handed out the key, a container spawn of a brokered CLI fails naming the way out; `LoginStatus.admin_key_broker` (the user's month); admin panel `BrokerControls` (delivery switch, default and per-user budgets, each user's month, Renew token), Manage CLIs shows the user's month; i18n ×5 (18 keys, help text changed); UntestedTag `server.agentKeys.broker`. |
| `2371b0cd` | Docs (context § The key broker + inventory row, plan §5.4 as built, user docs, file maps, TODO #2377) and the isolation script's broker section. |

**Design** (rationale in `context/server_gateway.md` § The key broker): the
administrator switches a key to broker delivery; listed users then hold only
a per-user token, the broker (the keeper's account) swaps it for the key,
meters and budgets. Built on the P3b decisions unchanged: only listed users
(the keeper mints tokens only for them and the broker re-checks the list per
request), Claude through the existing `apiKeyHelper` channel (the helper now
prints the token; Claude re-runs it on a 401, so a renewed token, a removal
or a switch back reaches a running Claude at its next request rather than
within ~5 minutes). Gemini/Vibe stay direct-only: their base-URL overrides
are not verified (Q2's research question), so the keeper refuses broker
delivery for them.

**Live steps** (a real server, after § P3b decisions'; TODO #2377):
1. Install as § P3b step 1: `--dry-run install` lists `systemctl enable --now
   tabtivity-keybroker.socket`; `systemctl status tabtivity-keybroker.socket`
   active; `sudo ss -ltnp 'sport = :8739'` shows systemd (pid 1) listening.
2. Alice offers a real Anthropic key to Bob (§ P3b decisions steps 2–4) and
   presses **Deliver through the key broker** on the Claude card; the card
   says users get their own token.
3. Bob opens a Claude agent tab: in a Bash tool call `printenv
   ANTHROPIC_BASE_URL` → `http://127.0.0.1:8739/claude`, `printenv
   ANTHROPIC_API_KEY` → nothing; `/status` names the API key from the
   helper; a prompt is answered. `sudo grep -l "<the key's last 16
   characters>" /proc/*/environ /proc/*/cmdline` → none of Bob's processes.
4. `sudo cat /var/lib/tabtivity-auth/claude/usage/bob.json` has this month's
   counts; Alice's card says "bob: N tokens this month"; Bob's Manage CLIs
   row shows his month.
5. Alice sets Bob's budget to 1 → Bob's next prompt fails with "your monthly
   budget on the administrator's key is used up …"; audit
   `agent-key-over-budget` (bob). Budget cleared → works again.
6. **Renew bob's token** while his Claude runs: its next request gets 401,
   Claude re-runs the helper and carries on (the helper now answers the new
   token). Verify this re-run on 401 — it is from Claude's docs only.
7. Bob's project with its container on: a brokered Claude tab there fails
   naming the broker.
8. **Deliver directly**: Bob's next Claude tab has no
   `ANTHROPIC_BASE_URL` and runs on the key as in § P3b decisions.
9. `curl -s -o /dev/null -w '%{http_code}' -X POST
   http://127.0.0.1:8739/claude/v1/messages -H 'x-api-key: x'` as any user →
   401; with `-H 'Origin: https://example.invalid'` → 403.
10. `sudo scripts/server-isolation-test.sh alice bob`: the broker section passes.

**Gotchas for the reviewer**: `keys_wire.rs` gained fields the daemon
compiles by `#[path]` (a new daemon against an old keeper reads `base_url:
None` = direct, fine; an old daemon ignores the new fields). Keeper and
broker share `StateDirectory=<slug>-auth` (two units, one account). The
budget is soft by the requests in flight. A budget refusal is `403`, not
`429`, so Claude shows it instead of retrying. `reqwest`'s gzip feature
decompresses, so content-encoding is never passed back. The broker's TLS is
the app's `reqwest`/rustls with the platform verifier (`ensure_crypto`
installs ring). Tokens survive a key rotation (they name the user).

### 3. OIDC login (§4.1)

| Commit | Content |
|---|---|
| `a8301819` | Gateway crate: `oidc_wire.rs` (shared by `#[path]`: `Link`, `Binding`, `nonce_for(public key)`, `claims_unverified`, `check_claims`), `oidc.rs` (config `oidc.json` 0600 in the gateway's state, discovery, pending sign-ins with PKCE and a binder cookie, code exchange), `db` `Account.oidc` + `set_oidc` (one person, one account) + `account_for_claims`, routes `/gateway/v1/oidc[/start|/callback]`, helper steps `OidcSet` (secret via `Exec::read_secret`, never in the plan), `OidcClear`, `OidcLink` (table + `--write-oidc-binding` as the user) and verbs `oidc-set`, `oidc-clear`, `user-oidc`; the gateway's state hand-back now includes `oidc.json`. Daemon: `services::server::oidc` (binding file, JWKS fetch + cache, RS256 via `ring` (new direct dependency, already in the tree) and ES256 via `p256`, `check_claims`, nonce spent once), `AuthStore::pair_verified` (pair's validation split out as `checked_device`/`register`), `host.rs` pair takes `oidc_token`, `--write-oidc-binding` verb; `backend-stale.sh` watches `oidc_wire.rs`. |
| `45ef8ed0` | PWA: `auth.ts` `oidcProvider`/`startOidc`/`finishOidcReturn`, the pending key in `authStore` across the redirect, `App.begin` finishes a return first (a paired one then goes to the lock set-up), `Pair` shows **Sign in with …** and a failed outcome; i18n ×5 (6 keys); UntestedTag `server.oidc`. |
| `04bc7de7` | Docs (context § OIDC sign-in, plan §4.1 as built, user docs, file maps, TODO #2378). |

**Design** (rationale in `context/server_gateway.md` § OIDC sign-in): a
provider sign-in replaces the invite code, nothing else — it pairs a device
key, and sessions stay device-key challenges. The gateway is the relying
party and routes; the account's daemon decides (signature, claims, its own
copy of the link, and a nonce that is a hash of the very key being paired),
so a compromised gateway cannot pair a key for an account without that
person signing in through it. The binder cookie stops the login-CSRF where a
sign-in someone else started (with their key) is completed in a victim's
browser.

**Live steps** (a real provider, e.g. a Keycloak test realm; TODO #2378):
1. Register `https://<server>/gateway/v1/oidc/callback` as the client's
   redirect URI (confidential client, code flow, PKCE allowed).
2. `sudo …/tabtivity-admin-helper --dry-run oidc-set --issuer https://…
   --client-id … --name "Lab SSO"` prints no secret; run it with the secret
   piped in; `sudo ls -l /var/lib/tabtivity-gateway/oidc.json` → `-rw-------
   tabtivity-gw`.
3. `sudo …/tabtivity-admin-helper user-oidc bob --sub <Bob's sub>`; as bob,
   `ls -l ~/.local/share/tabtivity-server/mobile-control/oidc.json` → `0600`,
   no secret inside.
4. A fresh browser at the server: **Sign in with Lab SSO** → the provider →
   back at the start page, paired, the lock set-up, then signed in as Bob.
   Gateway audit: `pair-oidc ok` (no identity, no token).
5. Sign in as a person not linked → "not linked to an account".
6. Start a sign-in, copy the provider URL into another browser and finish
   there → "started in another browser"; nothing paired.
7. `user-oidc bob --clear` → Bob's next provider sign-in pairs nothing.
8. If the realm can switch to ES256 signing, repeat 4.

**Gotchas for the reviewer**: `oidc_wire::valid_issuer` accepts
`http://127.0.0.1:` under `cfg(test)` only (the fake provider). The binder
cookie is `SameSite=Lax` on purpose. The gateway reads the token's claims
unverified, for routing only (it came from the token endpoint over TLS).
Spent nonces live in the daemon's memory: a daemon restart forgets them,
bounded by the 10-minute token age. The gateway's static `SIGN_IN_PAGE`
still names only the invite code.

### 4. The Tauri shell's Connect mode (§7.2)

| Commit | Content |
|---|---|
| `7e86d0ed` | `services::connect` (+ tests against a fake server: pairing, sign-in with a raw `r‖s` signature, both cookies + exact `Origin` + subprotocol on the upgrade, ticket download), `commands::connect` (`connect_status/_pair/_forget/_open`, the bridge `connect_ws_open/_send/_close`, `connect_open_download`; all `Client`, `commandClasses.ts` regenerated), the `connect` webview in the default capability (local origin; `capability_scope.rs` pins it), `tokio-tungstenite` moved from dev to normal dependency (no TLS feature: the app's tokio-rustls stream, `mail_engine::tls_config` now `pub(crate)`); `bridgeSocket.ts`, `installConnectTransport`, `wsInternals` native routing (`CONNECT_NATIVE`, window/webview/notification plugins, `open_file` via ticket), `main-connect.tsx` + `main.tsx` branch, `ConnectToServer.tsx` in Settings → Mobile; i18n ×5 (10 keys); UntestedTag `connect.window`; tests `ConnectTransport.test.ts`, `ConnectToServer.test.tsx`. Also fixes a type error the OIDC commit `45ef8ed0` left in `MobileAuth.test.ts` (a second argument to `toBe`; vitest ran, `tsc` failed — that commit's `npm run build` was red). |
| `d2a109d2` | Docs (context `web_client.md` § The desktop's Connect mode, plan §7.2 as built, user docs, file maps, TODO #2379). |

**Design and the deviation** (rationale in `context/web_client.md`): the
Connect window runs this binary's own frontend, not the bundle the gateway
serves — a remote origin with the window's IPC would let the server (or an
XSS on it) run native commands on the user's desktop. The socket is opened
in Rust because the window's origin cannot carry the server's
`SameSite=Strict` session or pass its exact-`Origin` check; frames are
bridged as events on a name the window registered before asking. Client
commands that belong to this machine run natively; everything else routes as
in a browser.

**Live steps** (TODO #2379; a real server with Bob as a user):
1. Desktop (frozen dev build at or after `7e86d0ed`): Settings → Mobile →
   Connect to a server: `https://<server>`, an invite code for bob
   (`sudo …admin-helper invite bob`), a name → Pair → "Paired with …";
   `ls -l ~/.local/share/tabtivity/connect/device.key` → `-rw-------`.
2. **Open the server window** → a second window titled with the server's
   host shows Bob's server workspace; the desktop's own window is unchanged.
3. In it: open a project, a terminal (`hostname` = the server), an agent tab.
   Copy text from the terminal and paste it into a local app (native
   clipboard); a notification from the server appears as a desktop
   notification; maximize/minimize work.
4. Open a PDF of a server project with **Open** (open outside): it lands in
   `~/Downloads` and opens in the local viewer.
5. Restart Bob's daemon (`sudo systemctl restart` its `tabtivity-serverd@` instance for bob): the window shows
   the link down, then reconnects and its terminals continue.
6. Server: Mobile settings list the desktop as a device; revoke it → the
   Connect window's next sign-in fails (link stays down). **Forget this
   server** on the desktop closes the window and removes `connect/`.

**Gotchas for the reviewer**: the bridge's frames go through Tauri events (a
JSON + base64 hop per binary frame — fine for terminals, not tuned for big
file reads). `WebShell`'s sign-out navigates to `/desktop/`, meaningless in
the Connect window. On macOS the window shares the main profile (no
`data_directory` there). The pairing key is a file, not the OS keychain —
the same choice as the daemon's identity key; flag if the keychain is
wanted.

### 5. Rootless Podman per user (§9)

| Commit | Content |
|---|---|
| `d063d126` | `sandbox::Engine` (Docker on a desktop, Podman on a server; `program`, `global_args` = `--cgroup-manager=cgroupfs --events-backend=file`, `create_args` adds `--userns=keep-id`), every engine call through it (`docker()`/`engine_output`, the exec wrap, preflight, sweep), `is_engine_cmd` in `launch_prep` (the tmux/fence skips); `policy.features.containers` (default **off**, fail-closed off) and `server::Feature::Containers` for `set_project_sandbox[_spec]`/`sandbox_preflight`, which move from `Admin` to `Core` (`commandClasses.ts` regenerated); a container spawn on a server with the switch off fails; the admin's Server settings toggle; prereq `podman` row (Podman, `newuidmap`/`newgidmap`, subordinate ranges per user — a warning); the isolation script's Podman section; i18n ×5 (2 keys); UntestedTag `server.containers`. |
| `362b6e7c` | The missing-image build/pull tab uses the current engine. |
| `dac408da` | Docs (`docker_containers.md` section, plan §9 row, user docs, file map, TODO #2380). |

**Design** (rationale in `context/docker_containers.md`): rootless Podman is
the user's own process tree — the same uid boundary as every other process
of theirs — so the container commands become the user's (`Core`), behind an
admin switch that starts off because the machine needs Podman and
subordinate id ranges first. No Docker socket ever reaches a user (the helper
still refuses `docker` group members).

**Live steps** (TODO #2380):
1. `sudo apt install podman uidmap`; `grep -E '^(alice|bob):' /etc/subuid
   /etc/subgid` lists both (else `sudo usermod --add-subuids
   200000-265535 --add-subgids 200000-265535 bob`); `sudo
   …/tabtivity-admin-helper check` → `podman ok`.
2. Alice (admin): Server settings → **Project containers** on.
3. Bob: a project → pill → Run this project in a container → the image
   is missing → the one-click build tab runs `podman build …` and succeeds.
4. A shell tab in the project: `id -u` = Bob's uid; `touch x` → on the host
   `ls -ln x` shows Bob's uid. As Bob outside: `podman --cgroup-manager=
   cgroupfs ps` lists `tabtivity-<id>`; as Alice: nothing; `sudo podman ps`
   (rootful): nothing.
5. `systemd-cgls` shows the container's processes under Bob's
   `tabtivity-users-bob.slice` (the cgroupfs choice). If Podman refuses
   cgroupfs without delegation, try `Delegate=yes` in the daemon unit and
   note it here.
6. An agent tab in it starts (P4's spawn gate and the P3b direct key still
   apply); a brokered Claude is refused naming the broker.
7. Alice switches containers off → Bob's next tab in that project fails
   naming the switch; existing containers stay until the session ends.
8. `sudo scripts/server-isolation-test.sh alice bob`: the Podman section
   passes.

**Gotchas for the reviewer**: Podman's runtime dir is not set explicitly:
without lingering there is no `/run/user/<uid>`, and Podman falls back to
`/tmp/podman-run-<uid>` — the daemon and tmux units share one private
`/tmp` (`JoinsNamespaceOf=`), so tabs and the daemon see one runtime dir.
A tab's `podman exec` runs on the host side like `docker exec` did (not
fenced). The fingerprint of a container spec is computed on the Docker argv
(the engine's additions come after), so a desktop project moved to a server
recreates nothing it should not.

### 6. Pair mode and in-tree worktrees for shared projects (§6.3)

| Commit | Content |
|---|---|
| `e36839db` | `share::checked_out` (every checkout of the repository: the main one and each linked worktree, from `git worktree list --porcelain`); `unreviewed` walks from all of them; `pending_review` shows the files per checkout ("(worktree <name>)") and its `commit` lists every checked-out commit, which `accept_in` marks; test `a_worktree_holding_unreviewed_agent_files_stops_agents_until_reviewed` (the real hub, a terminal merge in a worktree only); UntestedTag `server.sharing.worktrees`. |
| `dd581fd5` | Docs: `sharing.md` § In-tree worktrees and § Pair mode (designed, not built), plan §6.3, user docs, TODO #2381–#2383. |

**In-tree worktrees — design**: a member's clone is theirs alone, so its
worktrees are one uid's tree. Gate 1 (hookless, strict config) already
covered them (`is_shared_dir` is a prefix test; a worktree's
`config.worktree` and common config are sanitized). Gate 2 was the gap: it
read only the main checkout's `HEAD`, so a co-member's `AGENTS.md` merged in
a worktree started agents there unreviewed. Now every checkout counts, and
an unreviewed change anywhere stops agents anywhere in the project (simpler
and fail-closed). Not built: pushing or merging a worktree's branch through
the app.

**In-tree worktrees — live steps** (TODO #2381): in Bob's shared clone, Git
history → Worktrees → new worktree `wt` on a new branch; Alice pushes an
`AGENTS.md` change; Bob in a terminal: `cd …/.tabtivity/worktrees/wt && git
fetch shared && git merge shared/main`; an agent tab in the main checkout
and one in `wt` are both refused naming `AGENTS.md`; Shared projects →
Review shows it labelled "(worktree wt)"; I have reviewed these → both
start. A commit in `wt` with a `pre-commit` hook in `.git/hooks` writes no
marker.

**Pair mode — not built; needs the user (#2382).** Two uids writing one tree
breaks P4's premise that each member's `.git` is theirs alone. With a shared
`.git`, P4 review finding 11 (git's program-naming config keys beyond the
denylist) becomes cross-user code execution unless every such key is
refused (#2374) — and new git releases add keys. Without a `.git` in the
tree (members commit from their own clones), gate 2 must become a content
gate on agent files edited live. Both shapes, their hazards and what each
needs are in `context/sharing.md` § Pair mode. The in-tree session files are
not a blocker for worktrees (one uid) and are listed there for pair mode.

### 2. A shared consumer login — not built, as Q2 requires (§5.4)

Q2 (answered 2026-09-29) keeps the option but says each CLI's row "is
verified before that option is enabled for it", and the rows are research
only a real login can answer (refresh-token rotation, two holders refreshing
at once, a replica the CLI cannot write back or an access token alone, how a
leaked token is revoked). Nothing may be run against a real provider here,
so no CLI can pass, and Q11's "at the admin's own risk, terms quoted"
presupposes an option that can be enabled. Building the keeper-refreshed
replica machinery with every CLI locked off would ship untested code with no
effect, so it was not built. TODO #2383 lists the four checks per CLI and
what to build for the CLIs that pass; plan Q2 records the status.

### Done and remaining

- **Done**: 1 the key broker; 3 OIDC login; 4 the Tauri shell's Connect
  mode (one deviation: its own bundle, not the gateway's); 5 rootless Podman
  per user (behind an admin switch, default off); 6 in-tree worktrees for
  shared projects.
- **Remaining**: 6 pair mode (designed; the shape is the user's decision,
  #2382); 2 a shared consumer login (held off by Q2 until each CLI's row is
  verified live, #2383).
- **Red commit**: `45ef8ed0` (OIDC PWA) left a `tsc` error in
  `MobileAuth.test.ts` (`toBe` with two arguments) — vitest passed, `npm
  run build` would have failed at that commit; fixed in `7e86d0ed`. Every
  other commit was checked with the gates that cover what it touched.

### Needs the user

- **Pair mode's shape** (#2382), and with a shared `.git` the key list of
  #2374.
- **Connect mode's deviation**: the window runs this binary's frontend, not
  the gateway's bundle (no server-supplied code with native IPC). Keep?
- **Broker scope**: Claude only (the other CLIs' base-URL overrides are
  unverified); budgets in billed tokens (cache reads at a tenth) per UTC
  month; a budget refusal is `403`. Keep, or price per model?
- **Containers on a server** are `Core` again (the user's own rootless
  Podman) behind a new admin switch, **off by default**. Keep the default?
- **OIDC**: the gateway reads a token's claims unverified to route it (the
  daemon verifies); links by `sub` or by a provider-verified `email`. Keep
  email links?
- **Connect pairing key** lives in a `0600` file in the state dir, not the
  OS keychain (as the daemon's identity key). Keep?
- **A shared consumer login**: run Q2's checks (#2383) or drop the option.

### Gates (worktree, 2026-10-03, at `94acc183` + this docs commit, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile and web bundles) |
| `npm test -- --reporter=dot` | **704 files, 7111 tests**, all pass (+2 files, +13 tests) |
| `cargo test --workspace -q --no-fail-fast` | **all pass**: src-tauri lib **3301** (+12), 3 ignored; src-gateway **128** (+15); src-core 99; integration 169; the known flakies passed this run |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3205 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (the same pre-existing ones) |
| `cargo clippy --workspace --all-targets -- -D warnings` (rustc 1.97.1), `-p tabtivity --no-default-features --lib`, `-p app-serverd` | clean |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (RC/AR shims) | green; the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 233b7330..HEAD` | green (5940 added lines, 83 paths, 0 binaries); four false positives reworded before committing (a cookie named `secret`, a `client_secret` literal, a JWT-shaped test vector — now built from its parts — and a unit instance name) |
| `git diff --check 233b7330 HEAD` | clean (two whitespace slips fixed in this commit) |
| `npm run mobile:bundle` | green (`mobile-web/` changed) |
| `npm run backend:stale` | not run against the window: branch `hosted` is not what it runs |

## P5 review

*Written 2026-10-03 by the P5 reviewer, over `233b7330..c37580dc`. Nothing
run on a server, as root, or against a real state dir, port, `/srv` or
`/run`; no real provider, identity provider, key or token; the isolation
script and the admin helper were read, not run. Each fix has a test that
fails without it, except finding 8 (server mode is process-global, so the
switch cannot be flipped in a unit test) and the window wiring of finding 7
(its `close_all` is tested).*

### What was checked

- **Broker** (`broker.rs`, keeper, units, daemon spawn): the key goes out
  only in the upstream `x-api-key` (`set_sensitive`), never in an answer
  (fixed answer-header list), an error (`without_url`), a log or the audit;
  no redirect is followed, the upstream origin is fixed per CLI, TLS is
  rustls with the platform verifier. Paths: axum decodes the route before
  the exact-match allowlist, so `%2F`/`..` cannot widen it (one hole,
  finding 2); the query passes through but cannot change the host; an
  absolute-form request URI is just a path. Tokens: 32 random bytes,
  constant-time compare, file `0600` under `<slug>-auth`; the list, the
  delivery and the key are re-read per request. The socket unit holds
  `127.0.0.1:8739` from boot, the activation listener refuses a
  non-loopback fd; an `Origin` header is refused, and a DNS-rebound page
  still holds no token. Budget: checked before forwarding, soft by the
  requests in flight (≤ 16 per user); metering reviewed for aborted streams
  and errors (finding 1).
- **OIDC** (`oidc.rs`, `oidc_wire.rs`, gateway routes, daemon
  `server::oidc`, PWA): PKCE S256; `state` one try, taken with the binder
  cookie (`__Host-`, `HttpOnly`, `Lax`); nonce = hash of the key being
  paired, recomputed and spent once by the daemon; `alg` pinned to
  RS256/ES256 with the JWK's `kty`/`crv`/`alg`/`use` honoured (no `none`,
  no HMAC, RSA ≥ 2048), `jku`/`x5u`/header keys ignored; JWKS only via the
  configured issuer's discovery document (issuer must match, https
  `jwks_uri`); `iss`, `aud` (array needs `azp`), `exp`/`iat` with 120 s skew
  and 10 min age; the daemon checks its own copy of the link; redirect_uri
  is the configured origin's fixed path; the outcome redirect is a fixed
  word (the PWA validates the device id); provider errors are not
  reflected; the client secret only travels stdin → `oidc.json` (`0600`)
  → token endpoint, never a plan line, log or audit row.
- **Connect** (`commands/connect.rs`, `services::connect`, transport): the
  window loads only `index.html?connect=1`; the capability has no `remote`,
  so a navigation to a remote page gets no IPC; the bridge commands answer
  only the `connect` label, event names are validated; natively answered:
  six `client` commands plus the window/webview/notification plugins;
  `open_external_url` is http(s) only; the ticket download is the paired
  host's https `/content/` only, no redirects, a leaf file name, never
  overwriting.
- **Podman** (`sandbox.rs`, policy, prereq, isolation script):
  `--userns=keep-id` + `--user uid:gid`, no `--privileged`, `--cap-drop ALL`,
  `no-new-privileges`, no engine socket mounted, the project at its own
  path, fence/agent-home wraps unchanged (`is_engine_cmd`); the policy
  default and `fail_closed` are off; each user's rootless store is theirs.
- **Worktree gate** (`share.rs`): `git worktree list --porcelain` covers
  in-tree, outside-the-tree and prunable worktrees; one `rev-list` over all
  heads (cost: two git calls whatever the number of worktrees).
- Desktop unchanged (`Engine::current` is Docker off a server; Connect is
  additive), i18n ×5 (parity tests), UntestedTags, TODO #2377–#2383.

### Findings

| # | Sev | Finding | Status |
|---|---|---|---|
| 1 | Med | **Broker metering bypass.** A stream's output count comes only in its closing `message_delta`, so a client that stopped reading just before it (or a user pressing Esc) was billed one output token for the whole answer; a JSON answer names `usage` last, so a client could read the content and drop the connection before the count. Budgets could be outrun at will. | Fixed `ff12e743`: an unfinished stream bills its streamed text at 3 bytes a token; a JSON answer is read and metered whole before it is handed over. |
| 2 | Low | `GET v1/models/..` passed the allowlist (`.` is an id character); the URL parser resolved it to `GET /v1/` on the provider with the key. | Fixed `ff12e743`. |
| 3 | Low | The invite pair path forwarded its body as sent, so an `oidc_token` field reached the daemon's provider sign-in without the callback's state, binder cookie and code exchange (the daemon's signature/nonce checks still held). | Fixed `5edb9c12`: dropped at the gateway. |
| 4 | Low | The discovery document's endpoints accepted plain `http://127.0.0.1:` in every build (meant for tests only, like the issuer check). | Fixed `5edb9c12`. |
| 5 | Low | A callback with no binder cookie (another browser) answered "refused" and left the sign-in pending, unlike a wrong cookie; the live steps expect "started in another browser". | Fixed `75e3957e`: spent, "expired". |
| 6 | Med | **Connect opened any downloaded server file with the default app**: a file a server or a co-member named `setup.exe`/`run.bat` ran as a program on Windows (`.desktop`/`.sh` are the Linux cases); names could also carry `:` (an NTFS stream), a device name or a trailing dot. | Fixed `badfde57`: program-named files are saved, not opened (`opens_as_program`); names sanitized. |
| 7 | Med | **Connect sockets outlived their window.** An event to a closed window is no error, so a closed or reloaded Connect window left its sockets open, streaming frames to nobody, and the server serving (per-client PTYs, #2347) a client that was gone; every reopen added one. | Fixed `8db3cf9e`: closed on `Destroyed` and at a page load's start; the window is also hooked to the renderer crash reporter like the other late windows. |
| 8 | Low-Med | The project-activation warm-up (`up_for_project`) ignored the administrator's containers switch: a project switched on before still got its Podman container created on activation. | Fixed `bbaf138f` (`containers_allowed` on both paths). |
| 9 | Low | Review of worktrees: equal commits not adjacent were shown and marked twice; inserting `checked_out` had moved `unreviewed`'s doc comment onto it. | Fixed `fe57c087`. |
| 10 | — | **The Connect window holds the full desktop IPC** (the default capability; app commands have no manifest, so every command is allowed). Any script injection from server-rendered data — or a co-member's file in a shared project — becomes local native execution. Same posture as the main window rendering untrusted project files, but the server is a new source of that data. Narrowing it needs a Tauri app-command manifest. | Judgment call, open. |
| 11 | — | On macOS the Connect window shares the main profile, so the server workspace's `localStorage`/IndexedDB mixes with the standalone one's (settings can be overwritten). Candidate: `data_store_identifier` (macOS 14+). | Open (macOS cannot be compiled here). |
| 12 | Low | **Forget this server** removes the key and the record only; `<state>/connect/webview` (the server workspace's browser storage) stays — § P5 Connect live step 6 says `connect/` goes. Downloads land in `~/Downloads`, not the XDG/localized download folder. | Open. |
| 13 | — | Broker behaviour to know: switching a key to **direct** leaves running brokered Claude tabs pointed at the broker; their helper now answers the key, which they send to the broker (the keeper's own account) and get 401 until restarted. Switching to the broker sends a running direct tab's token to the provider (useless there). Budget soft by ≤ 16 requests in flight per user; `count_tokens`/`models` unmetered. | Judgment calls, as built. |
| 14 | — | OIDC email links (`email_verified` must be boolean `true`, case-insensitive): safe only with a provider that never marks a user-chosen address verified; multi-tenant providers where `email` is a mutable profile field are a takeover path. Prefer `--sub`. `oidc-set` with another issuer or client id leaves every daemon's binding on the old one, so provider sign-in fails closed until each `user-oidc` is run again. | Judgment (already in § P5 Needs the user); the re-link is worth a line in the user docs. |
| 15 | — | Rootless Podman with `--cgroup-manager=cgroupfs` and no delegation may refuse or ignore `--memory`/`--cpus`/`--pids-limit`; only the live run (#2380 step 5) tells. `check` matches `/etc/subuid` by user name only (a uid-numbered line warns falsely). | Open, live. |

### Gates (worktree, at `75e3957e`, run alone in sequence)

| Gate | Result |
|---|---|
| `npm run build` | green |
| `npm test -- --reporter=dot` | **704 files, 7111 tests**, all pass (unchanged: no frontend change) |
| `cargo test --workspace -q --no-fail-fast` | src-tauri lib **3302** (+1), 3 ignored; src-gateway **130** (+2); src-core 99; integration 169 — all pass; none of the known flakies hit |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3205 + 1**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (unchanged) |
| clippy `--workspace --all-targets -D warnings`, `-p tabtivity --no-default-features --lib`, `-p app-serverd` | clean (rustc 1.97.1) |
| `cargo check --workspace --target x86_64-pc-windows-msvc` (shims) | green, the same 5 pre-existing warnings |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 233b7330..HEAD` | green |
| `git diff --check c37580dc HEAD` | clean |
| `npm run mobile:bundle` | not needed (`mobile-web/` unchanged by the review) |

### Needs the user

- Everything in § P5 "Needs the user" stands. Add: finding 10 (keep the
  Connect window on the full capability, or invest in a command manifest);
  finding 14 (email links at all).
- Live steps § P5 still apply; add to the Connect steps: close the Connect
  window → `ss -tnp | grep <server port>` on the desktop shows no
  connection of the app's left; **Open** on a server file named `x.sh` → saved in Downloads,
  not run. Broker step 6: also press Esc mid-answer → the month still grows
  by the streamed part.

## Final fix round

*Written 2026-10-04 by the final implementer, over `5c87d3ed..` (base
`5c87d3ed`). Inputs: the two final reviews (A: security and isolation; B:
correctness, desktop behaviour, integration) and each reviewer's reading of
the other's, plus the user's queued decisions. Nothing run live, as root, on
a server, or against a real state dir, port, `/srv`, `/run`, provider, key
or container; no merge, rebase or push. Every fix has a test that fails
without it unless the table says otherwise.*

### Findings and queued items

| Item | What | Commit |
|---|---|---|
| B1 (high) | Windows test targets did not compile: the share/shared-calendar tests used the Linux-only gateway services, `UnixListener`, `PermissionsExt`; plus develop's `tmux_local` test gate. Gated to Linux/Unix. | `51dac2f4` |
| B2 (high) | `app-gateway` did not compile on macOS (`hub` called Linux-only ACL code; `getgrouplist` types). Every service module and both binaries are `cfg(target_os = "linux")`; `app-gateway` is a Linux-only dev-dependency. CI's Windows and macOS jobs now run `cargo check --workspace --all-targets`. | `51dac2f4` |
| B3 (high) | The server daemon ran none of the window's agent start-up work. `daemon::start_agent_work`: hook + hint scripts, `agent_auth::start`, the ControlMaster and askpass sweeps; `host::enable_background_relays`: `agent_turn::start` for browser clients (the desktop sidecar too) and, on a server, the usage samplers. Not on a server, on purpose: the stage wipe and the container/VM orphan sweeps (tabs live in the tmux unit across daemon restarts) and the `import_once`s (a desktop's own CLI files). TODO #2362 done; phone push for windowless turn edges is #2384. Wiring only, no unit test (real state dir). | `bccc75e5` |
| A1 + B6 + A2 (medium) | One fix: `model_allowlist::check_model`, server-only, at the request — policy list, else the shared Ollama's installed models (2 s timeout, 5 s cache); the dispatcher runs it on a blocking thread (`ollama-unreachable` on a timeout); `mail_ai::chat` runs it (classify on sync included); `ollama::host_setting` ignores `ollama_host`/`ollama_allow_remote_host` on a server (installed list and every request go to the shared loopback Ollama). `patch_settings` stays `core`. `TODO(#2339)` in `model_allowlist.rs` for the root-MCP lane. The P2 review's "`save_settings` is off, so the browser cannot write the model" was wrong — `patch_settings` is the path; corrected in `context/web_client.md`. | `36c3726a` |
| A5 (info) | A server's inbox sync hands the classifier at most 5 new messages, not 20. | `2d1a3d93` |
| B4 (medium) | Window and sidecar on one state dir. `services::process_lease` (file locks under `<state>/leases/`): containers held (shared) by each process with tabs in them and removed — switch, exit, start-up sweep, recreate — only when no other holds them; VMs claimed by the booting process (the other is refused, and never reaps it); a remote project's `sync_auto` and `git_peer` loops run in the one process that claims them. `sync.json` compare-and-swap across processes under its file lock (`CHANGED_ELSEWHERE`). Agent home preparation, every `agent_auth` adopt/place step and `exec_trust` approvals locked across processes. Not covered: a browser tab attaching to a local-tmux tab the window runs (#2358 is only the shared-PTY case). | `22c18b4b` |
| B5 (medium) | Browser box edits: new `core` command `patch_box` (one edit on the box as stored, under the file lock); the store saves through it and reverts with a toast on failure. Every refusal (`client`, `off` + reason, `admin`, `unknown`, `unsupported`, `feature-off`, `model-not-allowed`, `ollama-unreachable`) becomes a `RefusalError` reading as one i18n sentence (`transport/refusal.ts`, 5 languages). | `baca98f7` |
| B8 (medium) | Reconnect catch-up cut UTF-8 byte offsets as UTF-16 indexes; now cuts the encoded bytes. Non-ASCII test. (B13's `lastEndOffset` pruning in the same commit.) | `55af2184` |
| B7 (process) | AGENTS.md: the command attribute (`cfg_attr(feature = "desktop", tauri::command)`, `Ctx`, no `use tauri`), the class row + `commandClasses.ts` regeneration, `MODEL_ARG`, no whole-document saves; the gate list (workspace tests, no-desktop lib test, clippy ×3, Windows/macOS all-targets checks, `app-serverd` build + `ldd`). | `4786e3e2` |
| B9 (low) | Flaky tests: terminal batcher on tokio's clock throughout; sysstat cache test re-seeds when the generation moved; compat test retries a busy (ETXTBSY) script; codex_bind watch test skips without an inotify watcher (cause unconfirmed: instance exhaustion) and waits longer. | `d4e09f2c` |
| B10 (low) | **Not done**: the 31 lint warnings are on `develop` too, in 18 files this branch never touched; fixing them here means hook-dependency changes and 18 merge conflicts. TODO #2385 (fix on `develop`, then `--max-warnings 0`). | — |
| B11 (low) | VM proxy credentials on a server only; a desktop VM gets an empty token: an open proxy and byte-identical user-data (no re-provision). | `9f4be14e` |
| B12 (low) | Connect mode's Server → Secrets says the key is set up, renewed and released from the phone app or a browser; the Rust enrol/release exchange is in #2379. | `ca2afe3d` |
| B13 (low) | Browser access documented (DOCUMENTATION.md, `docs/help/mobile.md`; the token is the whole perimeter — A's addition); `PickGrantsState` in `core_state_types_are_distinct`; `--serverd` dev verb in the context file; `lastEndOffset` pruned (`55af2184`). The mail attachment write under the store lock is left as is (acceptable; unmeasured). | `b77df1ed` |
| B14 (merge) | Merge order and the `root_mcp.rs` resolution (CoreCtx form, `start_headless` in `run_with`, never sweeping, its local-model lane through `check_model`) written into TODO #2339. The merge itself is not this round's job. | `4be64689` |
| A3 (low) | The broker no longer gets the keeper's `StateDirectory=`: under `ProtectSystem=strict` + `ReadOnlyPaths=/var/lib/<slug>-auth` it reads keys, lists and tokens but cannot write them; its own `StateDirectory=<slug>-broker` holds the month counts and its audit rows (the keeper reads the counts there). A's `MemoryDenyWriteExecute` sub-point dropped (it was set). | `775faa9a` |
| A4 (low) | Connect opens a download only when it is an inert viewer type (allowlist: documents, pictures, plain text, media); anything else is shown in its folder. Windows downloads get the Mark of the Web. | `39f73d2b` |
| A6 (info) / queued | Keeper fingerprints only for listed users; unlisted = `no-key`, exactly a never-keyed CLI's answer. The daemon reads `no-key` as "holds none", so unlisted users' own logins keep moving between their homes. | `50121789` |
| A7 (info) | Already #2353; nothing changed. | — |
| Queued: Funnel | `admin-helper check` fails while Tailscale Funnel publishes a name proxying or TCP-forwarding to the gateway's listeners (`server.env`, else 8740/8741); no `tailscale` answer is a warning. | `dee7e363`, `b7f4b51e` |
| Queued: mail re-key gaps | `secure_delete` on during the re-key, `wal_checkpoint(TRUNCATE)` before the retire; reply-link digests moved to the current key in the messages batch; an unreferenced old blob re-sealed in place under its old name. | `ee81b0c0` |
| Queued: prune on `user-remove` | `user-remove` runs `<slug>-gateway keys-forget USER` → the keeper's root-only `forget`: off every key's list, with broker token and budget, audited. | `745257a6` |
| Queued: Manage CLIs help | Claude has its own help (API key helper, running Claude loses the key within ~5 min); the other CLIs' help names the variable and says running tabs keep the key until restarted. 5 languages. | `37b25329` |
| Queued: #2374 | Every other program-running git key refuses (never strips) a shared clone's git, naming the key (`SHARED_PROGRAM_KEYS`); `core.hooksPath`/`core.fsmonitor` pass. | `8b3a20d5` |
| Queued: #2375 | Reviews paged at 256 KB, digest over the whole text; panel and daemon refuse acceptance or a reviewed merge until every page was served. | `9a58ac6a` |
| Queued: Connect manifest | Own capability `connect.json` (window controls, notifications, events; `default.json` no longer reaches it) and a Rust gate on the invoke handler admitting only `CONNECT_WINDOW_COMMANDS`: socket bridge, `connect_open_download`, `open_external_url`, clipboard. | `edccb164` |
| Queued: OIDC by `sub` | `user-oidc --email` removed; a stored non-`sub` link is invalid and pairs nobody; docs and tests. | `5d7c3cc6` |
| Queued: decisions | Pair mode dropped for now, kept as a documented option (#2382); shared consumer login won't do (#2383). Plan Q2, §6.3, P5 list. | `0f3e1a29` |

### Design notes

- **Leases, not refusal-while-a-window-runs (B4).** A file lock dies with
  its process, so a crash leaves nothing held and no pid can be reused into
  a false owner; shared locks let the window and the browser both use one
  container. The manifest compare-and-swap makes a stale cache's write a
  retry instead of a lost update, so user commands in the non-owning process
  stay safe even while the other runs the loops.
- **The Connect narrowing is a wrapper, not Tauri's app-manifest ACL.**
  Declaring an app ACL makes *every* app command need a permission in every
  window — ~1000 commands to list for the main windows, generated files, and
  a wrong list would kill the main window's IPC, which cannot be checked
  here without running the app. The wrapper rejects in Rust before any
  command body for the `connect` webview only; plugins are narrowed by the
  new capability. `open_external_url` is on the list beside the decided
  five classes (links from server content); the clock, Super-key and power
  reads moved to the browser adapters.
- **`no-key` means "holds none" (A6).** Reading it as "unknown" would have
  stopped adopting every unlisted user's own login (agent_auth adopts
  nothing on unknown). A key file left from while a user was listed is now
  treated as theirs; withdrawing someone is a reason to rotate the key.
- **Server daemon start-up (B3)** deliberately skips the stage wipe and the
  container/VM orphan sweeps: tabs survive a daemon restart in the tmux
  unit, so a previous daemon's container is not an orphan.
- **#2374 refuses rather than strips**: stripping would silently break
  signing, merge drivers and credential helpers; the refusal says which key
  and how to unset it.

### New live steps (in addition to every earlier section's)

Desktop (the frozen dev build at or after this round):
1. **Browser access, one state dir (B4):** with the window running a
   container agent in project X, switch the browser from X to Y →
   `docker ps` still lists X's container; quit and reopen the window while
   the browser has a container tab → it survives. Boot a project VM in the
   window → opening it from the browser says the VM runs in another window.
   A remote project active in both → only one process logs auto-sync; flip a
   file's sync marker in both at once → one says "changed by another window".
2. **Boxes in the browser (B5):** add/remove a project, recolour, hide a
   pill → still so after a reload, and the window shows the same. (The
   revert-and-toast on a refusal is covered by `BoxAssignment.test.ts`.)
3. **Reconnect (B8):** in the browser, a Claude tab printing `⏺`/box drawing;
   drop the network for a few seconds → after reconnecting no character is
   doubled or missing.
4. **Desktop VM proxy (B11):** an existing Proxy-egress VM boots without
   re-provisioning (its host key unchanged) and Claude/Codex reach their APIs.
5. **Connect (A4, narrowing):** terminal, agents, files, clipboard copy,
   notifications, minimise/maximise/close and Open on a server PDF still work;
   Open on `x.terminal` / an extensionless file → saved and shown in its
   folder; in the devtools console of the Connect window,
   `__TAURI_INTERNALS__.invoke('get_settings')` is refused ("may not call");
   Windows: a downloaded file's Properties say it came from another computer.

Server (after § P5's):
6. **Agent start-up (B3):** an agent tab's turn state shows in the browser
   and follows `/clear`; restart the daemon → no dead ControlMaster in the
   unit's `/tmp/<slug>-ssh-<uid>`, `<state>/hooks/` holds the hook script.
7. **Allowlist (A1/B6/A2):** policy list without the mail model → Summarize
   says the model is not allowed; a sync classifies nothing; `ollama_host`
   set to another machine in a user's settings → ignored; stop Ollama → a
   completion answers "did not answer in time" within seconds, the terminal
   stays live.
8. **Broker (A3):** `systemctl cat <slug>-keybroker.service` shows
   `StateDirectory=<slug>-broker` and `ReadOnlyPaths=/var/lib/<slug>-auth`;
   a brokered prompt grows `/var/lib/<slug>-broker/claude/usage/<user>.json`;
   the admin card still shows the month.
9. **Funnel:** `tailscale funnel --https=<gateway https port> on` →
   `admin-helper check` fails `funnel` naming the name; off → passes.
10. **user-remove:** remove a listed user → their name is gone from every
    Agent credentials list (audit `agent-key-user-remove` by `root`).
11. **Fingerprints:** as an unlisted user, the keeper answers `no-key` to
    `fingerprints` (isolation script's keeper section, or `socat`).
12. **#2374:** in a shared clone `git config merge.ours.driver true` → the
    app's git refuses, naming the key; unset → works.
13. **#2375:** a co-member's ~400 KB `CLAUDE.md` → the review pages; accept
    stays disabled until the last page.
14. **Mail re-key:** after a revoke, the Sent replies strip of an older
    message still lists its reply; `mail.db-wal` is empty after the re-key.
15. **OIDC:** `user-oidc NAME --email x` is refused; `--sub` works.

### Needs the user

- `open_external_url` kept in the Connect window's command list (links
  would otherwise go through `window.open`); drop it if links may break.
- B10's 31 lint warnings belong to `develop` (#2385).
- A6's consequence: a removed user's saved copy of the admin key is now
  treated as their own login — rotate the key when removing someone.
- The merge into `develop` and #2339 (B14's order in TODO #2339).

### Gates (worktree, 2026-10-04, at `bb83faf2`, run alone in sequence; then `git diff --check`'s one finding fixed in `61bb561b`)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile, web bundles) |
| `npm test -- --reporter=dot` | **705 files, 7117 tests**, all pass (+1 file, +6 tests) |
| `cargo test --workspace -q --no-fail-fast` | **3719 passed, 0 failed, 3 ignored**, 22 binaries (src-tauri lib 3316, src-gateway 133, src-core 100, integration) |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3218 + 1 passed**, 3 ignored |
| `npm run lint` | 0 errors, **31 warnings** (pre-existing, on `develop` too; #2385) |
| clippy `--workspace --all-targets -D warnings`, `-p tabtivity --no-default-features --lib`, `-p app-serverd --all-targets` | clean (rustc 1.97.1) |
| `cargo build -p app-serverd` + `ldd` | vdso, libgcc_s, libm, libc, ld-linux only |
| `cargo check --workspace --all-targets --target x86_64-pc-windows-msvc` (RC/AR shims) | **green** (was 13 errors, B1); only pre-existing non-Linux dead-code warnings |
| `cargo check --workspace --all-targets --target aarch64-apple-darwin` (CC/AR shims so `ring`'s build script completes) | **green** (was red, B2); pre-existing warnings (`tauri-runtime-wry` patch, two `agent_fence` items) |
| `scripts/brand-check.sh` | green (50 entries) |
| `scripts/privacy-check.sh 5c87d3ed HEAD` | green (2718 added lines, 94 paths, 0 binaries, 27 commits) |
| `git diff --check 5c87d3ed HEAD` | one blank line at EOF in `BoxAssignment.test.ts`, fixed; clean after |
| `npm run mobile:bundle` | not needed: `mobile-web/` unchanged (`npm run build` builds the phone app anyway) |
| `npm run backend:stale` | not run against the window: branch `hosted` is not what it runs |

Red commits: `dee7e363` left one clippy finding in the gateway crate (fixed by
`b7f4b51e`); `baca98f7`…`bb83faf2` carried a trailing blank line in a test
file (diff-check only, fixed by `61bb561b`). Every other commit was checked with the gates that
cover what it touched.

## Open points (2026-10-05)

Moved to [`server.md`](server.md) (2026-10-06), the server version's front
door: status, every user decision in one list, open problems (incl. #2389,
the desktop vs server agent-API-key overlap) and open decisions, and the
order of the live runs. Keep them there, not here.

## Merge `develop` → `hosted` (2026-10-07)

The first half of #2386: `develop` at `a6ed2c7a` (214 commits past the
branch base `f3efd50b`) merged into `hosted` at `0b4fedf4`. 39 files
conflicted (the final review had previewed ~11; `develop` had moved on since,
notably #2339, the desktop agent API keys, per-phone Mobile access, markup
rounds/undo and the markup questions MCP). Resolved by hand, one Fable
session, no subagents; the merge commit carries every fix below so the branch
never has a red commit.

### How each conflict class was resolved

- **Command files.** Develop's new or re-signed commands take the hosted
  form: `#[cfg_attr(feature = "desktop", tauri::command)]`, `Ctx` instead of
  `AppHandle`, `app_core::rt::spawn_blocking` instead of Tauri's. Touched:
  `copilot.rs`, `pdf_markup.rs`, `projects.rs`, `boxes.rs`,
  `mobile_control.rs`, `ollama.rs` (`run_load(&CoreCtx, …)`), `agents.rs`,
  `agent_tasks.rs` (`cancel_lost_phone_rules(&CoreCtx, …)`), `fs.rs`,
  `tex.rs`, `terminal.rs`, `api_proxy.rs`. Develop's new
  `commands/markup_mcp.rs` was converted the same way (change hook takes a
  `&CoreCtx`) and joined `tauri_host::CONVERTED_COMMAND_FILES`.
- **`commands/root_mcp.rs`.** Develop's `Notice`/`NoticeSink`, `bind`/`serve`
  split and `start_headless` kept; `ServerState.app: Option<AppHandle>` became
  `ctx: Option<CoreCtx>` — `Some` in the window's `start(CoreCtx)` (root and
  markup lanes routed, `serves_root`), `None` in the Mobile host's
  `start_headless`. The markup lane stays window-only, as develop built it.
  `root_mcp::grant_root` reads the Ollama host through hosted's
  `host_setting` (the server pin), develop's other three locals dropped.
- **`services/mod.rs`.** Hosted's `pub use app_core::services::…` re-exports
  plus develop's new modules (`markup_mcp`, `markup_rounds`, `agent_exec`,
  `git_bounded`, `agent_api_keys`, `api_proxy`, `api_prices`, `api_usage`).
  `git_guard` moved **back** to `src-tauri` (#2347 gave it `home_io`, which
  lives there); `src-core::fence_scope::run` takes a `prepare` hook instead
  of reaching for `agent_exec` (the desktop passes `agent_exec::apply`, in
  `main.rs` and the daemon's `main`). The daemon's `main` also answers
  `--agent-exec`, as the desktop binary does, since `agent_fence::launcher_step`
  puts that step in front of bwrap for any spawn carrying a secret.
- **`build.rs`.** Hosted's `core` dispatcher generator plus develop's
  Windows manifest `build_tauri()`, gated on `desktop`.
- **Secrets on tmux (#2389's first collision).** Develop's rule stands: a
  CLI's common variable (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) is never in
  `tmux_local::SECRET_ENV`; secrets ride app-named carriers which the
  `--agent-exec` step maps. Hosted's administrator's key for Gemini and Vibe
  (`server::agent_keys::prepare_spawn`) now rides the carrier of the
  registry's `api_key_env` too; `agent_exec::targets()` is `ENV_VARS` plus
  the registry's `api_key_env`s; `SECRET_ENV` lists the two extra carriers
  (`…AGENT_SECRET_ANTHROPIC_API_KEY`, `…_MISTRAL_API_KEY`, ten slots). Hosted's
  conditional vendor-slot claiming (`is_vendor_key`/`claims_update_slot`, P3b
  review) and its test went: with no vendor name listed there is nothing to
  condition. A project container still gets the raw variable in its
  `docker exec` environment (no `agent_exec` step inside; `key_envs` doc says
  so). Claude's helper delivery is untouched.
- **Boxes.** Hosted's `patch_box` per-edit store path kept (develop's
  `saveBoxes`/`adoptRevisions` wrapper dropped: no `save_boxes` caller is
  left in the store); develop's `save_boxes`/`ensure_box_folder` answer what
  they wrote, `set_box_mobile_access` takes `devices`. Develop's revision
  tests were rewritten against a `patch_box` fake backend
  (`BoxAssignment.test.ts`).
- **Mobile host.** Develop's `Phone` request identity: hosted's secrets and
  vault handlers take `phone.device_id()`. `HostState` holds both hosted's
  `web` client state and develop's git-overview caches. `auth.rs`: hosted's
  invites, ECDH keys and signed actions beside develop's hidden sections and
  `read_paired_devices`. Phone failure codes `feature_off` and
  `callback_not_yours` got i18n keys (`mobile.failure.featureOff`,
  `.callbackNotYours`) in all five dictionaries, as develop had moved the
  table to keys.
- **Settings.** Manage CLIs rows show develop's "uses API key"/budget state
  and hosted's administrator-key state side by side (`own` → `state`).
- **Classes.** Rows for develop's new commands: `agent_api_key_*` →
  `Off(OsKeychain)` (#2389: the server's keys are the keeper's);
  `ensure_ollama_running_unattended`, `load_installed_ollama_model` → `Admin`
  (user decision: only the admin loads/starts models; admin commands are not
  in `MODEL_ARG`); the rest `Core`. `commandClasses.ts` regenerated.
- **Docs.** Filemaps three-way merged row by row (four rows hand-merged);
  AGENTS.md context list is the union; TODO #2339's two notes kept.

### Still open after this merge

- The `TODO(#2339)` in `model_allowlist.rs` stays: the root (local-model)
  lane is still served only by the window's `start(CoreCtx)`; the daemon's
  host runs `start_headless` without it, so no local-model MCP request reaches
  the shared Ollama from the daemon yet.
- #2389 proper: develop's `api_proxy` (per-tab tokens, keychain source, USD
  ledger) and hosted's keeper/broker both exist on the branch; `api_proxy::start`
  runs in the window's setup only, and its three commands are `off` on a
  server. One path is still owed — see `server.md`.
- The second half of #2386: `hosted` → `develop`.

### Gates (worktree, 2026-10-07, on the staged merge before its commit)

| Gate | Result |
|---|---|
| `npm run build` | green (tsc + desktop, mobile, web bundles) |
| `npm test -- --reporter=dot` | **742 files, 7579 tests**, all pass |
| `cargo test --workspace -q` | **all green**: src-tauri lib 3627 passed, 4 ignored; src-gateway 133; src-core 95; integration binaries green |
| `cargo test -p tabtivity --no-default-features --lib --test server_secrets` | **3528 + 1 passed**, 4 ignored |
| `npm run lint` | 0 errors, **28 warnings** (develop's 31 minus three; #2385) |
| clippy `--workspace --all-targets -D warnings`, `-p tabtivity --no-default-features --lib`, `-p app-serverd --all-targets` | clean |
| `scripts/brand-check.sh` | green (50 entries) |
| `git diff --check` | clean |
| `cargo check --workspace --all-targets --target x86_64-pc-windows-msvc` / `aarch64-apple-darwin` | **not run** in this merge session — owed before `hosted` → `develop` |
| `cargo build -p app-serverd` + `ldd` | **not run** — owed before `hosted` → `develop` |
| `npm run backend:stale` | not run against the window: branch `hosted` is not what it runs |

Red commits: none — the merge lands as one commit with every fix in it.
Flaky on the first full run under load, green when rerun alone and in the
second full run: `api_usage::the_book_writes_on_flush_and_reads_its_file_back`
(a scheduled flush's sleep) and `git_bounded::a_fifo_nested_ignore_times_out…`
(a 700 ms timeout).

### Merge review (2026-10-07, one reviewer, Opus-class subagent at the user's request)

Six findings, all closed in the follow-up commit on top of `828be59f`:

1. **Confirmed.** `tmux_local::trailing_shell`'s unfenced-with-carriers branch
   (the Host session's shell after its CLI) unset only the two proxy
   carriers, so the administrator's Vibe key carrier stayed in the user's own
   shell. Now every `SECRET_ENV` carrier is unset; a test holds it.
2. `launch_prep::drop_api_keys_for_old_tmux` (tmux < 3.2) would have dropped
   the administrator's key silently, against `prepare_spawn`'s "never a
   silent fall-back": on a server that spawn now fails naming the way back
   (tmux ≥ 3.2, or the user's own login).
3. The daemon's `main` never called `agent_exec::forget_inherited_carriers()`
   in its non-step modes (`--agent-shim`, the daemon, admin verbs); it does
   now, as the desktop binary's `main` does.
4. `markup_mcp_*` as `core`: kept, with the reason written beside the rows
   (a daemon answers them empty until #2339 serves the markup lane there;
   `off` would refuse the browser client's markup view the day it does).
5. Filemap: `root_mcp.rs` row no longer claims a daemon runs `start`.
6. Filemap `boxes.ts` row and `openBox`'s comments no longer speak of a
   whole-list save the store no longer makes; the revision-adoption guard
   itself stays (a revision is not an edit).

Found sound by the reviewer: the `root_mcp.rs` port, every spawn path's
carrier step, `fence_scope::run`'s hook, the boxes store, the `Phone`
bindings, `auth.rs`'s union, the frontend joins, the i18n keys and the other
filemap rows.

## Merge `develop` → `hosted` (2026-10-10)

`develop` at `f4f06fb0` (95 commits past the last merge's `a6ed2c7a`: the
2026-10-08 threat-recheck fixes, macOS/Windows completion, the media-viewer
GPU-decoder demotion, terminal file drops, the spawn-generation guard) merged
into `hosted` at `7f84eba8`; then `develop`'s KaTeX bump `6754d5cd` on top.
13 files conflicted; resolved by hand in one session, no subagents.

- **Command files** (`sheets.rs`, `sqlite.rs`, `sync.rs`, `agents.rs`,
  `commands/terminal.rs`): develop's new signatures (`project_id`
  confinement, `PullOutcome`, local OpenCode changes) in the hosted form —
  `cfg_attr(feature = "desktop", …)`, `Ctx`/`ctx.get`, `app_core::rt`.
  `pty_drop_files` takes `Ctx`; `PtySpawned` carries both `attached` and
  `resting`.
- **`terminal/mod.rs`: attach PTYs × spawn generations.** A tab's own spawn
  inserts through develop's `insert_current_spawn` (refused unless its seq is
  still the id's newest) and its route opens under that seq; an attach PTY
  (TODO #2347) takes a fresh `next_spawn_seq()` and the plain `insert_with`
  (no launch prepared it, so `is_current_spawn` would refuse it). Teardown
  still skips attach PTYs before develop's guarded `launch_prep::on_tab_gone`;
  the reader task's `agent_fence::on_tab_gone(&id, seq)` stays tab-only.
  `route_open_as` folded into `route_open_at(id, tab, seq)`; `PtyEntry`
  keeps `meta`, `drop_dir` and `seq`.
- **`pty_drop_files` is `Client`** (new row + rationale in `command_class.rs`,
  `commandClasses.ts` regenerated): it reads OS-drop paths of the machine the
  user sits at; a daemon would read its own disk outside the user's roots.
- `services/mod.rs`: develop's new `webkit_video` and `win_links` stay in the
  desktop crate (nothing in `src-core` spawns children that must strip them).
- CI: the Windows/macOS jobs keep hosted's core-crate tests and workspace
  check and take develop's staged clippy step and comments.
- Filemap rows merged row by row (both sides' additions kept).

Gates: `cargo check`/`clippy --workspace --all-targets -D warnings` clean;
`cargo test` src-tauri 3743 passed (4 ignored), src-core 95, gateway/serverd
133; `npm run build`; `npm test` 755 files / 7681 tests; `npm run lint` 0
errors, 28 warnings (= develop); `brand-check` ok. Not run: the
Windows/macOS cross-checks and the serverd `ldd`. Nothing run live.

## #2389: one agent-API-key path (2026-10-10)

User decisions (2026-10-10): `api_proxy` is the one delivery path; server
keys from the keeper/broker or the per-user vault; one budget model in
billed tokens (the USD figure an estimate only); Mistral Vibe admin keys
dropped; a keyed container spawn fails naming the way out; `pty_drop_files`
stays `Client`; `hosted` → `develop` waits. Built in the main session, no
subagents, five steps — plan and progress in `docs/done/agent_key_path_plan.md`:

1. `1db2a95a` token budget (ledger v2, token reservations, the old USD limit
   as a hint, Manage CLIs in million billed tokens).
2. `25a4e8b6` the daemon runs `api_proxy`; the API-key commands are `Core`;
   a locked vault says so.
3. `4314db72` admin keys through the proxy (`Grant::admin`, `for_proxy`,
   broker forwarding); the `apiKeyHelper` path, raw-key carriers, container
   key delivery and the registry's `api_key_env` column removed; the keeper
   offers keys only for `KEY_CLIS`.
4. `78713cab` one "runs on" control per CLI.
5. Docs: `server_gateway.md` (admin keys, broker), `server.md`, the hosted
   plan's §5.4 amendment, `api_chat_plan.md`, `threat_model.md`, TODO #2389.

Gates at each step: clippy (workspace, all targets) clean; Rust tests 4143;
frontend 7682 (755 files); lint 0 errors / 28 warnings; build; brand-check.
Not run: the Windows/macOS cross-checks, the serverd `ldd`. Nothing live.

**Live steps owed** (a test server with the gateway, keeper and broker):
1. Desktop: save an Anthropic key with a 5 M-token limit, set Claude to
   "my API key", run a prompt: the count moves in billed tokens with an
   ≈ $ figure; lower the limit below it → the next prompt is refused.
2. Server, own key: a user saves a key (vault unlocked) and runs Claude on
   it; lock the vault → the rows say "sign in on a paired device".
3. Server, admin key direct: the admin offers a Claude key to Bob; Bob
   picks "the administrator's API key" → his own-key choice turns off, a
   new tab runs, `/proc/<pid>/environ` of the agent holds only the proxy
   token. Withdraw → his running Claude is refused within a minute, a new
   tab fails naming the way back.
4. Server, brokered: switch the key to the broker → Bob's prompts reach the
   broker with his token (the broker's usage file counts them), the row
   shows his month; Renew his token → one request fails, the next works.
5. A container project with Claude on a key → the tab fails naming the way
   out; a shell-typed `claude` on the admin key → fails naming the agent tab.

## Merge `develop` → `hosted` (2026-10-11)

`develop` at `32d65f6a` (14 commits past `6754d5cd`: markup rounds from
the viewer ask only through `markup_ask`, the desktop markup links back to
its PDF and shows the agent tab's dialog, the phone's project drawer with
agent files and Git, Claude's folder-trust dialog, Windows test fixes, the
release workflow) merged as `363b3669`. One conflict,
`docs/filemap_frontend.md`, resolved with develop's rows (the stale
duplicate MarkupView row dropped). No new Tauri command, so no class row.

Compared against the plan: of the phone requests a window answers, only
`MarkupQuestions`/`MarkupAnswer`/`MarkupDismiss` and
`LocalModels`/`LocalModelMutate` were added after the branch base — both
unanswerable on a server until the step below.

Gates on the merge: clippy (workspace, all targets; no-desktop lib) clean;
cargo test src-tauri 3747 (4 ignored), core 95, gateway/serverd 134;
`npm test` 757 files / 7701 tests; `npm run build`. Not run: the
Windows/macOS cross-checks, the serverd `ldd`. Nothing live.

## #2390: markup questions on a server (2026-10-11)

Built in the main session, no subagents. The markup lane's asks live in
the process that serves it, and only the window served it — on a server
(no window) agents had no `markup_ask`/`markup_done` and every markup card
stayed empty.

- `root_mcp::Runtime` gains `serves_markup`; `grant_lanes` grants the
  markup token on it (was `serves_root`). The window: true. The Mobile
  host's listener: only a server daemon's — `start_headless(notify,
  markup: Option<&CoreCtx>, …)` gets the host's context when it runs behind
  the gateway (`Listen::Unix`), installs the `markup-mcp-changed` hook on
  it (the browser clients' event sink) and routes `/mcp/markup`. `/mcp`
  (root) still needs a window.
- The browser client's `markup_mcp_*` commands (`Core`) run in the daemon,
  so they read the same asks unchanged.
- Phone: `markup_call` asks the window on a desktop; on a server
  (`WebClientState::on_server`) it answers in-process (`markup_here`) with
  the bridge's steps (`MobileBridgeHost.tsx`): list + ticks, the path only
  for the Focus banner; answer → `markup_mcp_answer` → the prompt held for
  the tab via `headless::hold_prompt` + `PhoneHolds::hold` (typed at once),
  `markup_mcp_reopen` and `delivery_failed` when the hold fails; dismiss.
- My call (superseded by #2392, admin phone allowed): on a server the phone's Local models routes answer `403
  local_models_disabled` (`local_models_closed`) — no window to answer them,
  and the shared Ollama is the admin's (plan §3.3); the phone leaves the
  section out.
- Tests: the router routes `/mcp/markup` (never `/mcp`) for a server
  listener; `host` `a_server_daemon_answers_markup_from_its_own_asks`
  (list shape, answer held as a phone hold with the device, a second
  answer `409 answered`, dismiss idempotent, no target → `tab_not_found`,
  Local models closed behind the gateway); `markup_mcp::test_open_ask`.
- Docs: `context/markup_mcp.md`, `context/server_gateway.md` (listener
  inventory row, which still said "not started by a daemon"),
  `context/web_client.md`, the plan's §7.3 as-built note, `server.md`,
  TODO #2390.

**Live steps owed:** TODO #2390's manual test.

## #2391: every agent MCP lane on a server (2026-10-11)

User: "also give the server the mcp tools". Built in the main session, no
subagents, on top of #2390.

- `commands::root_mcp`: `start_headless(notify, server: Option<&CoreCtx>,
  …)`. With the daemon's context the listener is set up as the window's
  (`serve_everything`, shared with `start`): review sandboxes swept, push
  and markup change hooks and the schedule/push notices emit through the
  context (to the browser clients), and `serve` gets the context — so
  `/mcp` (root, local-model, reader) and `/mcp/markup` are routed and
  `Runtime { serves_root, serves_markup }` are both true. `ServerState`'s
  separate `markup` flag from #2390 is gone: the context decides both.
- `host.rs`: passes `core_ctx` when behind the gateway (`Listen::Unix`); a
  desktop's Mobile host passes `None` (schedule, push, help only).
- `model_allowlist.rs`: the `TODO(#2339)` resolved — the local-model lane
  forwards no model to Ollama.
- The browser client needed nothing: the review, session, import, status
  and push commands are `core`, and the frontend has no server gate on the
  root console or its badges.
- Mail reads by a local-model root tab on a server go to the shared Ollama
  (the admin's service; it persists nothing) — the admin is root-equivalent
  there anyway. Not a new decision; noted.
- Test: the router test now proves a server listener routes all five paths.
- Docs: `server.md` (open problem 3 settled), plan §7.3 and the allowlist
  note, `server_gateway.md` inventory row, `web_client.md`, filemap, TODO
  #2391.

**Live steps owed:** TODO #2391's manual test.

## #2392: the admin's phone Local models on a server (2026-10-11)

User, after my call to close phone Local models on a server: "shouldn't the
admin also have a phone access". Built in the main session.

- `local_models.rs`: `answer_here` — the window bridge
  (`lib/mobileLocalModels.ts`) ported for a daemon: `snapshot` (rows, or
  `stopped` / `not_installed` / `unreachable`), `list_from` (pure; resident
  wins over a phone load in flight, `for_tabs` from the account's
  `ollama_roles.tabs` / `ollama_model`), load via
  `load_installed_ollama_model` (installed names only), unload via
  `stop_ollama_model` (`model_loading` while a phone load warms it), start
  via `ensure_ollama_running_unattended` on a spawned task with
  `START_PENDING` / `START_FAILED`. `commands::ollama::phone_loading` reads
  the existing phone-load claims.
- `host.rs`: `local_models_closed(state, headers)` — on a server, closed
  unless the gateway role header says `admin` (the gateway strips any
  client-sent `x-gateway-*` and sets it on every forwarded request);
  `local_models_call` answers in-process on a server, asks the window on a
  desktop.
- Not ported: the window's load map for loads started elsewhere (a load
  the admin starts from the browser client shows as idle on the phone
  until resident) — accepted.
- Tests: `local_models` `a_server_lists_like_the_window_bridge`; the host
  server test checks the role gate (no header / `user` closed, `admin`
  open, a desktop never role-gated).

**Live steps owed:** TODO #2392's manual test.

## Merge `develop` → `hosted` (2026-10-11, the performance work)

`develop` at `80142cc7` (140 commits past `32d65f6a`: the performance plan
S1–S13 and the tab cost plan T1–T3, CI changes, the thin-LTO revert) merged
in one session, no subagents. 13 files conflicted; the terminal path is
where the two met.

- **`terminal/mod.rs`: activity digests.** `develop` replaced the per-PTY
  `terminal-activity` event with one `terminal-activity-batch` per digest
  tick across every hidden route (`DigestClock`). Kept, on `hosted`'s
  Tauri-free emitter: `arm_digest_tick(&CoreCtx, …)` →
  `address_digest_batch` (an attach route's entry names its tab, as its
  other events do) → `emit_activity_batch` (a broadcast on the desktop; on a
  server each viewing client gets only its routes' entries, #2345). The
  per-PTY `Routed::Activity` path and its closure are gone.
- **Sleeping panes × attach PTYs.** `develop`'s sleeping route outlives its
  spawn until a wake or `pty_kill`. A browser client that leaves never
  wakes its panes, so `web_client::reap_client` now calls
  `route_forget_sleep` for each PTY it tears down (else the route leaked).
- **`commands/terminal.rs`:** `pty_scrollback` takes `wake`,
  `pty_remove_view` takes `sleeping`; both keep `Ctx` and `pty_id_for`.
- **`persist_lane` (state-file commands in arrival order).** The window's
  `invoke_handler` is `gate_connect_window(persist_lane::ordered(…))`; the
  Tauri half is `desktop`-gated, `is_ordered` is not. The browser client
  had the bug the lane fixes — each call ran on its own task, so two
  `patch_settings` sent back to back could land out of order — and now
  takes the same commands in arrival order (`web_client` `ordered_turn`).
- **Transcript watches** (`transcript-changed`): installed in the window on
  its system context and in a browser-serving host
  (`start_background_relays`), so the browser Reader is pushed, not polled.
- New commands `file_size`, `agent_transcript_unwatch`: `cfg_attr`, `Ctx`,
  class rows (`core`), `commandClasses.ts` regenerated.
- `net_usage`, `network.rs`, `git.rs`, `agents.rs`, `services/mod.rs`
  (`ordered_lane` beside the core crate's `text_completion`), CenterPanel
  (`IS_HOST_WINDOWS` kept), TerminalView (`waking` + `launchAttached`),
  terminalBus (output taps + `lastEndOffset`), filemaps row by row,
  AGENTS.md's two cross-OS paragraphs folded into one.
- Cross-checks found four test helpers used only by Unix tests (two from
  #2390 today, two from #2347): gated `cfg(unix)`.

Gates: `npm run build`; `npm test` 796 files / 7956 tests; `npm run lint` 0
errors, 28 warnings (= develop); `cargo test --workspace` src-tauri 3822,
core 95, gateway/serverd 134; the no-desktop build 3723 + 1; clippy ×3
clean; Windows clippy (`src-tauri`, all targets) and `cargo check
--workspace --all-targets` for `x86_64-pc-windows-msvc` and
`aarch64-apple-darwin` (check-only shims) green — only the vendored
`tauri-runtime-wry` patch's 5 known macOS warnings; `app-serverd` links
libc/libm/libgcc only; brand-check ok. Nothing run live.

### Review of this merge (2026-10-11, same session, no subagents)

Every conflict resolution re-read against `git show --remerge-diff`, and the
terminal path traced end to end. One bug, fixed; the rest held.

- **Fixed: a server client's sleeping pane went deaf.** A pane put to sleep
  removes its view, and a server addresses a PTY's events to the windows
  with a view, so a sleeping browser tab got no activity batch (no activity
  dot, no decision-prompt glow) and no heir decision while asleep; and a
  page that left with a shared tab asleep left the route asleep for good
  (`reap_client`'s `route_forget_sleep` covers only the PTYs it tears down).
  `OutputRoute.sleepers` now holds the windows whose view left sleeping;
  `event_windows()` (viewers + sleepers) addresses the activity batch,
  `terminal-exit`, the other PTY events and `release_client`'s heir; output
  still goes to viewers only. A wake drops the sleepers whose window is
  back; `route_drop_window_views` drops the gone window's and, when none is
  left, ends the sleep. Test `a_sleeping_server_pane_hears_its_events_…`.
- Held: the ordered browser calls (`ORDERED_TAIL` is per process, i.e. per
  user daemon, like the window's one lane; a turn is taken after the call's
  permit, so no wait cycle); the host's `transcript_watch::install` runs in
  the host's own process, so it cannot displace the window's sink (first
  `install` wins per process); watch ids carry a random per-window prefix;
  `develop` added no `IS_WINDOWS`/`IS_MAC` use that should be the host's OS;
  `file_size`, `agent_tab_*`, `net_usage`, `network.rs`, `git.rs`, the
  CenterPanel/TerminalView/terminalBus hunks are both sides' intent.

## #2387: no link opener in the Connect window (2026-10-11)

User decision 2026-10-10. `open_external_url` left
`CONNECT_WINDOW_COMMANDS` (`commands/connect.rs`) and `CONNECT_NATIVE`
(`wsInternals.ts`): a link in server content now takes the browser adapter
(`window.open`, http(s) only) and never reaches this machine's URL handler;
the Rust gate refuses the command from that window. Whether the Connect
webview then opens the link at all is untested — accepted with the
decision. Tests: the gate's refused list, `ConnectTransport.test.ts`.

#2388 (user, 2026-10-11): `src-tauri/gen/schemas/macOS-schema.json` is
committed beside the Linux and Windows schemas; the macOS check no longer
leaves an untracked file.

Gates after the review fix, #2387 and #2388: `npm run build`; `npm test`
796 files / 7956 tests; lint 0 errors, 28 warnings; `cargo test
--workspace` 22 suites green (src-tauri 3823); the no-desktop build 3724 +
1; clippy ×3 clean; Windows clippy clean; the macOS check green (the 5
known `tauri-runtime-wry` warnings); brand-check ok. Nothing run live.

**Ready to land** on `develop` after one more `develop` → `hosted` merge
(`f5c77bbf`).

## Server parity (2026-12-22)

What `develop` added since the server landed (2026-10-11) and a server did not
have, in four areas. Never run live.

- **Agent lanes.** `Runtime::serves_print`/`serves_tabs` are the root lane's:
  the window and a server daemon, never a desktop's Mobile host. `tabs_mcp_*`,
  `print_mcp_*` and the two `cockpit_*` commands are `core`; a browser on a
  desktop's Mobile host gets an empty view. A print PDF crosses as a binary
  frame (`web_client/raw.rs`). The daemon runs the helpers itself
  (`server_bridge/helpers.rs`; why: `context/tab_messaging_mcp.md`).
- **Daemon.** `--local-relay` and `--sheet-read` are answered (cut-network
  tabs and the spreadsheet viewer were broken); Copilot's sign-in goes to the
  vault; the release check runs for an administrator only and
  `InstallKind::Server` never downloads; `admin-helper cli-remove`; the local
  lane asks the model allowlist; `create_event`/`update_event`/`delete_event`
  and the shared-calendar commands follow the feature switches. Heartbeat and
  crash records are left to systemd and the journal.
- **Assistant.** Not offered on a server, now in the backend too
  (`commands::assistant`, `discovery::assistant_open`).
- **Browser client.** `clientAdapters.ts` + `browserHidden.ts` cover every
  `client` command the app calls (`BrowserClientCommands.test.ts`).
- **Phone.** `host/server_bridge.rs` answers in the window's place.
  Refused on a server: local-model, mode, API-key, root, other-machine and
  teleport launches, Diverged, moving to another machine, the clicker, VPN,
  the assistant and Claude's usage panel.
- **Found on the way, desktop too:** a tab's changed-files run now ends before
  its answer is sent (a call right after it read nothing), and a card's alert
  sends the phone its project's name, not the raw id.

**Live steps** (a test server from `scripts/server-vm.sh`, two accounts)
1. Admin: install the `.deb`, `admin-helper check`, `cli-install claude`, run
   it as the second user, `cli-remove claude`.
2. Admin in the browser: Settings → Updates offers no download. CLI badges
   show after a few minutes; the other user sees none.
3. Two agent tabs in one project: one messages the other, the cockpit's
   Messages show it. With two pages open and wake on, the idle agent wakes once.
4. Ask an agent for a helper and approve it, then close every page. Reopen:
   it went on, the asking tab got its answer, and any page can open its screen.
   After `systemctl --user restart` of the daemon none is left (`tmux ls`).
5. Ask an agent to print a PDF: review, approve, the browser's print dialog.
6. Copy a PDF page into another PDF; paste a screenshot into an agent tab;
   present a PDF and a deck; export a session and open an inbox file.
7. "Local models only" project with Cut network on: a local tab starts, a
   model outside the allowlist is refused. Open an `.xlsx`.
8. Phone: Alerts and their ✓, a mail reply, archive and restore a tab, resume
   an earlier chat, start an agent in a worktree, a CLI's sign-in tab. With the
   phone idle, a finished turn sends a notification.
9. Turn Mail off in the server settings: the phone's Mail section goes.
10. Administrator: switch Copilot off; the other user's completion stops with a
    note, and they cannot allow it for a project.
