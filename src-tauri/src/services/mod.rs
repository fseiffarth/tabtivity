// Groups of modules in subfolders (docs/filemap_backend.md). Every module is
// re-exported under its old name, so `crate::services::agent_fence` and
// friends still resolve; `remote` and `root_mcp` are their own group's root file.
pub mod agent;
pub use agent::{
    agent_api_keys, agent_artifacts, agent_auth, agent_bin, agent_cache, agent_changes, agent_cli_handoff, agent_chats, agent_defaults, agent_exec,
    agent_features, agent_fence, agent_global, agent_hint, agent_history, agent_home, agent_storage,
    agent_import_offer, agent_install, agent_pending_timers, hook_shell, install_cache, install_cleanup, install_fence, install_user_path, agent_latest, agent_privacy, agent_prompts, agent_registry, agent_relocate, agent_resume_pinned, agent_session, agent_shim,
    agent_sqlite, agent_tasks, agent_transcript, agent_turn, agent_versions, antigravity_line, antigravity_login, antigravity_session, assistant,
    assistant_attach, assistant_model_probe, claude_doctor, claude_limits, claude_otel, claude_token, cli_overview, codex_bind, codex_segments, codex_store, copilot_auth, copilot_session, cursor_session, google_chat,
    model_catalog, model_rows, muse_session, next_prompt, npm_cache, opencode_models, opencode_session, opencode_store, scope_guard, transcript_watch, warmup_watch,
};
#[cfg(unix)]
pub use agent::codex_package;
pub mod api;
pub use api::{api_meter, api_prices, api_proxy, api_proxy_port, api_usage};
pub mod calendar;
pub use calendar::{caldav, calendar_alarms, calendar_recurrence, calendar_store, todo_board};
pub mod git;
pub use git::{ci_watch, git_bounded, git_ci, git_credentials, git_guard, git_hardened, git_hosting, git_init, git_peer, git_pr, git_release, git_worktrees, github_api, worktree_links};
pub(crate) use git::git_pointer;
pub mod mail;
pub use mail::{
    mail_ai, mail_attach, mail_authres, mail_complete, mail_contacts, mail_crypt, mail_crypto, mail_engine,
    mail_filters, mail_pgp, mail_reader, mail_rekey, mail_sanitize, mail_store,
    mail_thunderbird,
};
pub mod mcp;
pub use mcp::{cockpit_mcp, git_push_mcp, help_mcp, markup_mcp, print_mcp, project_lanes, schedule_mcp, tab_helpers, tabs_mcp, web_lane};
// The process-wide rustls provider every TLS client in the app relies on.
pub mod crypto_provider;
// One shared, at-most-a-second-old reading of the process table for the
// background loops that each walked `/proc` on their own timer.
pub mod proc_table;
pub use app_core::services::schedule_usage;
pub use app_core::services::agent_usage;
// The Undo of a PDF markup round that applied the marks directly: git-tree
// snapshots of the work tree in the round's own object store under the state
// dir, reverse-applied only when nothing changed since.
pub mod markup_rounds;
pub mod markups;
// Landlock's abstract-socket scope (X11, D-Bus) the fence enters before bwrap.
#[cfg(target_os = "linux")]
pub use app_core::services::fence_scope;
// The AI switch: the side panel's power button, read by every AI gate.
pub mod ai_switch;
// "Check for a new Tabtivity" against the GitHub releases page: version compare,
// per-platform asset pick, staged download, per-platform install.
pub mod app_update;
pub use app_core::services::big_folders;
// Ask-once approval for project-supplied programs Tabtivity runs on the host
// (git hooks, latexmkrc, a project's own prettier), re-asked when they change.
pub mod exec_trust;
// In-app browser (TODO J #61): reader-mode fetch+sanitize, the live-page window
// registry, and download quarantine. See docs/browser_plan_{b,c}.md.
pub mod brand_migration;
pub mod browser_engine;
// What the phone's composer may attach from the desktop: recent screenshots and
// pictures by opaque id, copied into the project inbox on request.
pub mod desktop_images;
// What the background "Tabtivity (dev)" freeze (`scripts/package-dev-auto.sh`) is
// doing, read from that script's own state files for the header's dev-build
// chip. Compiled to "no chip" unless the binary was built from a checkout.
pub mod dev_build;
// The checkout's `todo/*.md` groups for the dev build's side-panel Todo view.
pub mod dev_todo;
pub mod copilot;
// Directory-handle-relative I/O inside agent-writable homes: what every
// unfenced write into a scope home goes through.
pub mod home_io;
// Folder copy for the file tree: no link below the top level is followed, no
// special file is read, and bytes and entries are bounded.
pub mod tree_copy;
pub mod hpc_mode;
// Local port forwards over a remote project's ControlMaster, so a server a
// remote tab prints opens in this machine's browser (docs/context/port_forwards.md).
pub mod port_forward;
// Which IDE a project tree belongs to (`.idea/`, `.vs/` + `*.sln`, `.vscode/`)
// and which installed program opens it — never one named inside the tree.
pub mod ide_detect;
pub mod local_loss;
// Per-turn checkpoints: a snapshot of an agent tab's folder as each turn begins and
// ends, in a store of its own under the state dir, and a restore with its own undo.
pub mod checkpoints;
// The per-scope tab archive: tabs put away on purpose, beside the saved layout.
pub mod tab_archive;
// The way a fenced agent with no network reaches the local Ollama and a few of
// Tabtivity's tools (Local models only + Cut network, docs/context/local_models_only.md).
#[cfg(unix)]
pub mod local_lane;
// Who owns a loopback listener (`/proc/net/tcp{,6}`, Linux): Ollama, the API
// proxy's remembered port and the phone's sign-in relay judge the owner, not
// the address.
pub mod loopback_owner;
// Hosted plan §3.3: every registered Tauri command's class (core / client /
// admin / off) and the test that fails when one is added without a row.
pub mod command_class;
// Hosted plan §10 P2: the generated `core` dispatcher a server host answers a
// browser's `invoke` with, the class check in front of it, and
// `server_capabilities`.
pub mod core_dispatch;
// Hosted plan §3.3: the admin-allowed model list a browser client's
// completion / local-model requests are held to before they reach Ollama.
pub mod model_allowlist;
pub mod model_speed;
// Hosted plan §3.5: a picked server file as a single-use grant, so the mail
// commands never take a frontend path even in the browser client.
pub mod pick_grants;
// Server mode: the per-user daemon behind the gateway (hosted plan §10 P3).
pub mod server;
// Who may touch a file on Windows: `restrict_to_owner` (icacls, the Windows
// spelling of a 0600 key/state file) and `admin_locked` (the trusted-helper
// check of `paths::system_executable`). Pure SID/ACL decisions, tested
// everywhere.
pub mod private_file;
// Connect to a server (hosted plan §7.2, P5): pairing, sign-in and the
// desktop socket a Connect window is bridged to.
pub mod connect;
pub mod copy_progress;
pub mod mobile_control;
pub mod net_usage;
// The Ollama client: endpoint, listener owner gate, bounded HTTP, capability
// and locality reads (moved down from `commands::ollama`, S5).
pub mod ollama_client;
// The loopback-only + no-cloud-model gate of the local-model jobs whose input
// is private (the mail assistant, the agent next-prompt suggestion).
pub mod ollama_local;
// One queue for Tabtivity's own local-model requests: grouped by model, typing
// first (agent tabs never pass through it).
pub mod model_queue;
// The local-model coding agents and the launch lines a local-model tab runs.
pub mod local_drivers;
// Local-model runtimes besides Ollama: the seam, the saved runtimes and the
// bounded transport they share with Ollama (`docs/local_runtimes_plan.md`).
pub mod local_runtime;
pub mod openvpn;
pub mod process_lease;
pub mod project_runtime;
// `<state_dir>/pty.log`: one line per PTY spawn, replace, kill and exit.
pub mod pty_log;
// The projects.json write side: serialized read-modify-write + entry patches.
pub mod project_registry;
// The project scaffold catalog: the root docs a project can hold, their
// templates and their three states (missing / template / edited).
pub mod scaffold;
// The agent CLIs' own per-project memories (Claude's auto memory, Codex's
// memories), listed and read through agent-home handles, read-only.
pub mod agent_memory;
// The boxes.json store and the box tab scope (`box:<id>`, its allowed roots).
pub mod box_store;
// Which roots the absolute-path file commands may touch, and the
// handle-based open that holds them to it.
pub mod fs_confine;
pub mod prompt_blame;
pub mod remote;
pub use remote::{agent_host_move, remote_credentials, remote_import, remote_scaffold, remote_sync, remote_transcript, remote_usage, sftp, ssh_common, ssh_exec, sync_auto, sync_op, sync_take_newer, sync_task, tar_stream, worker_sync};
pub use app_core::services::remote_agents;
pub mod restore_service;
pub mod root_mcp;
pub use root_mcp::{root_mcp_import, root_mcp_mail, root_mcp_review, root_mcp_security};
// The project container bind-mounts host paths straight into a Linux container
// and maps the host uid/gid, so it is Unix-only today *at runtime*: Windows
// refuses at the `pty_spawn` call site (and `up_for_project` no-ops) rather
// than running a tab unwrapped. The module itself compiles everywhere — the
// kill/lifecycle seams (PtyRegistry, project switch, app exit) call into it
// unconditionally.
pub mod sandbox;
// Spreadsheet parsing in a limited child process of the main binary.
pub mod sheet_reader;
pub mod skills;
// SyncTeX read natively: reverse and forward search, page anchors, map freshness.
pub mod sync_handoff;
pub mod synctex;
// The tracked external-app windows and their launch origins (managed state).
pub mod window_registry;
// Dictionary-backed (Hunspell/spellbook) spell check for the native editors.
pub mod spell;
pub mod state_gc;
// When a run died, when no handler could say (`crash.log`'s PREVIOUS RUN DIED).
pub mod run_heartbeat;
// The open-file soft limit raised at launch; descriptor headroom before a
// renderer reload.
pub mod fd_limit;
// TensorBoard event files read natively (the training-curves viewer).
pub mod tfevents;
pub mod terminal_service;
// The Windows session host's cross-platform core (`docs/windows_session_host_plan.md` §2).
pub mod session_host;
// Same-user named-pipe IPC on Windows (protected DACL, peer SID checks, token
// file): the admin pipe and the session host.
pub mod local_pipe;
pub mod terminal_locale;
pub mod tmux_local;
// The session mux: one seam in front of every local persistent-session use
// (tmux on Unix, the native session host on Windows).
pub mod session_mux;
// The launch assembly `pty_spawn` and the sidecar's headless spawn share
// (headless owner plan, H1b).
pub mod launch_prep;
// Agent-authored tab metadata (`cockpitMeta`), host-owned inside the tab set.
pub mod cockpit_meta;
// Result references (`tab_set_results`): project gate, path checks, explicit open.
pub mod cockpit_results;
// The shared tab set with a version and per-operation merge (headless owner
// plan, H1): what `save_tab_layout`'s whole-snapshot write became.
pub mod workspace;
// The single-client timer lease (headless owner plan, H2, interim): one
// window fires schedules, alarms and syncs at a time.
pub mod timer_lease;
pub mod token_stats;
// The UI's main threads (this process's, each renderer's) asked to rtkit for
// nice -10, so the work agent tabs start cannot outrank typing.
#[cfg(target_os = "linux")]
pub mod ui_priority;
pub mod usage_stats;
// Project VMs (`docs/vm_projects_plan.md`): the third trust tier — the whole
// project inside a hardware-accelerated QEMU guest (KVM on Linux, HVF on
// macOS, WHPX on Windows) reached only over SSH/SFTP (no shared filesystem),
// plus its allowlisting egress proxy and the built-in cloud-init seed writer.
pub mod iso9660;
pub mod vm;
// The desktop's speech engine (docs/desktop_voice_plan.md): the microphone,
// whisper and read-aloud belong to the machine the user sits at, so the
// daemon's build leaves it out.
#[cfg(feature = "desktop")]
pub mod voice;
pub use app_core::services::vm_proxy;
pub use app_core::services::web_safety;
pub use app_core::services::webkit_a11y;
// GPU video decoders demoted while the DMA-BUF renderer is off, so the media
// viewer's frames decode where the software painter can draw them. Installed
// before the first webview, stripped from spawned children.
pub mod webkit_video;
// Whether the window starts on WebKit's GPU paint path (the experimental
// `gpu_compositing` setting), and the 2D-canvas switch every webview gets.
pub mod webkit_gpu;

// Privilege-free directory links on Windows (junctions via `mklink /J`),
// shared by box member links, the state-dir migration and project import.
pub mod win_links;
pub mod window_service;
pub mod desktop_space;
pub mod window_state;
// Which screen a native-Wayland popout was last truly shown on, and when a
// toolkit reading may become that record (kept across a crash in a small file).
pub mod popout_screen;

pub use app_core::services::text_completion;
// One FIFO worker thread: the state-file commands' way off the GTK thread.
pub mod ordered_lane;
// Handing a file to the OS default app: launcher types and executables are
// refused (threat recheck gap 21, decision C2).
pub mod os_open;
// The app windows' navigation and new-window gate (decision D6).
pub mod nav_gate;
