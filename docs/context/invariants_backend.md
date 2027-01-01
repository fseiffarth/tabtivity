# Backend invariants

Rules for `src-tauri/` that an agent would otherwise get wrong. `AGENTS.md`
§ Invariants points here and keeps the security / data-loss rules itself.
Read this file whole before your first backend edit of a session.

## New Tauri commands

The server daemon builds the library without Tauri, so every new command:

- `#[cfg_attr(feature = "desktop", tauri::command)]`, never a bare
  `#[tauri::command]`.
- Take `tauri_host::Ctx` (or nothing), never `AppHandle`/`State`/`Window`;
  no `use tauri::…` outside `#[cfg(feature = "desktop")]` code.
- A row in `services::command_class` (`core`/`client`/`admin`/`off`), then
  regenerate `src/lib/transport/commandClasses.ts`:
  `UPDATE_COMMAND_CLASSES=1 cargo test -p tabtivity --lib --
  the_generated_command_classes_ts_is_current`.
- A command that names an Ollama model gets a `model_allowlist::MODEL_ARG`
  row.
- A browser client cannot run a whole-document save: give a new store a
  patch or compare-and-swap command.

## Remote & sync

- Remoteness is explicit (`remote_target_for{,_dir}` and host-aware variants);
  never infer it from paths. `services::remote` is the source of truth.
- `worker_sync` is push-only, tracked files only; never `git clean`.
- Lockstep (`git_peer`) owns tracked files, byte-sync owns the rest; keep the
  `drop_tracked` split. A tracked edit reaches the peer only once committed:
  don't "fix" that into continuous mirroring.
- Byte-sync is opt-in per path and ignores `.gitignore`; preview before
  pulling big trees.
- OpenVPN is machine-wide; `VpnIndicator` owns it: no project-scoped UI.
- Containers: one session container per local project, project mounted at the
  same absolute path; `services::sandbox` owns lifecycle.
- `hpc_hosts` gates background behaviour and outranks `careful_hosts`.

## Agents

- An agent's permission mode is its own CLI's. Tabtivity injects no mode flag
  and has no mode toggle; `agent_session` only re-applies the mode Claude's
  hook recorded on `--resume`. Don't grow that into a mode Tabtivity chooses.
  (The Manage CLIs Codex auto-review switch only edits the user's own Codex
  config in the Tabtivity-wide layer; it is off unless the user turns it on.
  Codex 0.180 reviews by itself when no reviewer is named, so
  `agent_global::default_codex_reviewer` writes `user` into a home that names
  none, at the user's decision of 2026-12-24; it never replaces a value.
  `default_codex_windows_sandbox` adds only `features.prefer_mxc`, only where
  the config's `elevated` sandbox was never set up.)
- The assistant scope (`assistant`, Tabby) is the one place Tabtivity pins an
  agent CLI's *tool set* (the web tools and the read-only help docs only, argv
  built by `services::assistant`, never taken from the renderer or phone);
  that is not a mode. Its home never gets the `agent_global` layer, and no
  page fetch runs inside its fence: fetches go through the web lane
  (`services::web_lane`, `/mcp/web`). Rationale and limits:
  `docs/context/assistant.md`.
