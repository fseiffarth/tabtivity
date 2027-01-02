//! The `agent` group of `services/`: every module here is re-exported from
//! `services/mod.rs`, so `crate::services::<module>` keeps resolving.

// Provider API keys (keychain) handed to the CLIs the user switched on, at spawn.
pub mod agent_api_keys;
// The Claude credential mirror: one Tabtivity-owned inode mounted into every
// fenced/contained tab in place of `~/.claude/.credentials.json`, kept in step
// with the host file by in-place writes — a file bind mount pins an inode, and
// Claude rotates that file by rename.
pub mod agent_auth;
pub mod agent_bin;
// "Continue with another CLI": a tab's conversation, notes and working tree written as
// one HANDOFF.md in the scope's agent home for the next CLI to read.
pub mod agent_cli_handoff;
// The files that conversation changed, as the diffs its CLI recorded — the
// desktop Reader's Changes panel.
pub mod agent_changes;
pub mod agent_defaults;
pub mod agent_chats;
// `--agent-exec`: an agent's secrets mapped from their app-named carriers to
// the CLI's own variable names, just before the agent runs (no common name on
// the user's tmux server).
pub mod agent_exec;
// What a live agent tab was handed (sandbox, MCP servers, skills, API key),
// for the tab hover card.
pub mod agent_features;
// Default-on Linux filesystem boundary for local agent tabs.  The authority
// decision and root computation stay AppHandle-free; terminal spawn only applies
// the resulting bubblewrap argv.
pub mod agent_fence;
pub mod agent_global;
pub mod agent_hint;
// The deck skill, beside the send skill while the deck experiment is on.
pub mod deck_skill;
// The tabs, markup and git lanes' routine, out of their servers' instructions.
pub mod lane_skills;
// Where each CLI keeps its conversations in an agent home, for export/import.
pub mod agent_history;
pub mod agent_home;
// What each CLI's sessions take up in a scope's agent homes, and deleting
// them (Disk Usage pane).
pub mod agent_storage;
// The first-start question a fresh install is asked before this computer's
// agent logins and config are copied.
pub mod agent_import_offer;
pub mod agent_install;
pub mod install_cache;
pub mod agent_cache;
// The sandbox an agent CLI's installer, update and uninstall run in: writes only the
// install root, sees neither the home nor the state dir (docs/install_fence_plan.md).
pub mod hook_shell;
pub mod install_fence;
// After an install: old Codex releases and the installers' download caches go.
pub mod install_cleanup;
pub mod install_user_path;
pub mod agent_latest;
// The npm download cache the Windows agent homes share.
pub mod npm_cache;
pub mod agent_privacy;
pub mod agent_prompts;
// The built-in agent-CLI registry (`AGENTS`) and its lookups.
pub mod agent_registry;
// An agent tab's conversation taken along to another worktree (the Reader's
// branch chip).
pub mod agent_relocate;
// Whether a respawn would resume an agent tab's own conversation: the stop
// sweep's check before it ends an idle tab (docs/done/agent_tab_stop_plan.md).
pub mod agent_resume_pinned;
// Whether an agent tab's CLI holds a timer of its own that has yet to fire:
// the stop sweep leaves such a tab running.
pub mod agent_pending_timers;
pub mod agent_session;
pub mod agent_shim;
pub mod agent_sqlite;
pub mod agent_tasks;
// The local-model "what's next" suggestion: the session's last turn, sent to
// a loopback Ollama for the one line the user would likely type next.
pub mod next_prompt;
// The stored conversation behind an agent tab (Claude's session log, Codex's
// rollout) as the prompt/answer entries the phone's Focus view lays out.
pub mod agent_transcript;
// The turn state an agent's own hooks report (working / decision / done),
// relayed from the hook script's per-tab record to the window's activity
// store — the authority for the tab's working and finished marks.
pub mod agent_turn;
// Which release of each agent CLI is installed vs. the one Tabtivity's parsers
// were checked against: the version recipes, the "verified against" notes from
// docs/third_party_update_checklist.md as data, and the day-long probe cache.
pub mod agent_versions;
// Claude's trace spans as a second, separate source of token counts (experimental
// `claude_otel_tokens`; docs/claude_otel_tokens_plan.md): a loopback OTLP receiver and its ledger.
pub mod claude_otel;
// Claude's long-lived token (`claude setup-token`): kept in the keyring,
// the fallback login of every Claude tab with no shared login, local and remote.
pub mod claude_token;
// The 5-hour and weekly limits of a Claude tab on that token, off its status line.
pub mod claude_limits;
// Windows, where no fence exists: a Claude tab refuses tool calls that name a
// path outside its project (a `PreToolUse` hook run by the app's own binary).
pub mod scope_guard;
// `claude doctor`'s API connectivity section (2.1.331+): the Check API
// connection action in Manage CLIs runs it in the probe home and parses it.
pub mod claude_doctor;
// One overview of the CLIs in use: plan, account, usage windows
// (docs/done/cli_overview_plan.md).
pub mod cli_overview;
pub mod codex_bind;
// A thread kept in several rollouts, after a way back to an earlier prompt.
pub mod codex_segments;
// Codex's release package, fetched ahead of its installer with no deadline and
// a resumable `.part`; the installer's own download has neither.
#[cfg(unix)]
pub mod codex_package;
// Codex's own SQLite thread store (`~/.codex/state_<n>.sqlite`), read
// read-only for the model a Codex tab is running now that its releases
// no longer write the JSONL rollout the model tag used to come from.
pub mod codex_store;
// Copilot CLI sign-in for fenced tabs: Tabtivity keeps the token in its own
// keyring entry (the fence hides the keyring) and hands it to each fenced
// Copilot as COPILOT_GITHUB_TOKEN.
pub mod copilot_auth;
// macOS: the `security` in front of the system's that keeps Claude's login in its file.
#[cfg(any(target_os = "macos", test))]
pub mod keychain_shim;
// Copilot CLI's own session store: the tab's pinned session, its events, its
// folder's chats (the Reader's chat, Diffs and Resume menu).
pub mod copilot_session;
// Meta Muse Code's session store: the Reader's chat, the Resume menu and a
// restored tab's `resume --last`.
pub mod muse_session;
// Cursor CLI's chat store: the Reader's chat and Diffs, the Resume menu and a
// restored tab's `--resume <id>`.
pub mod cursor_session;
pub mod opencode_models;
pub mod opencode_session;
pub mod opencode_store;
// Antigravity's PreInvocation hook: which conversation is each tab's own.
pub mod antigravity_session;
// Whether Antigravity's stored login still works: `agy login --status`.
pub mod antigravity_login;
// Antigravity's status-line command: context left, effort, title and an
// approval wait, from its footer's JSON.
pub mod antigravity_line;
// The plans an Antigravity chat wrote, read back for the phone and the Chat.
pub mod agent_artifacts;
pub mod google_chat;
// Change notifications for the transcripts the desktop Reader shows.
pub mod transcript_watch;
// The chat assistant's profiles, system prompt and chat folder (docs/done/assistant_plan.md).
pub mod assistant;
// Whether a chat has had an `@` attachment: the backend's own record, read by the web lane.
pub mod assistant_attach;
// Claude's own `/model` list for the assistant's chats, read by a short-lived probe.
pub mod assistant_model_probe;
// The rows each CLI's own model picker last drew, per installed build.
pub mod model_rows;
// Each CLI's model list as it prints it outside a session, refreshed as tabs open.
pub mod model_catalog;
// What the scheduled warm-up reads of a CLI that ends at once: its signed-out line.
pub mod warmup_watch;
