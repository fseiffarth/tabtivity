# 07 Agent sessions, hooks, transcripts, checkpoints, automation — full threat reanalysis 2026-12-23

HEAD `cdc8abfad` (`develop`). Read-only review. Nothing was run in the app; paths are under `src-tauri/src/` unless they start with `src/` or `docs/`.

## Coverage

**Files read whole (production code; test modules skipped)**
- `services/agent/`: agent_session.rs, hook_shell.rs, agent_turn.rs, agent_tasks.rs, agent_transcript.rs, agent_transcript/{rewound,steps}.rs, agent_changes.rs, agent_changes/shell.rs, agent_sqlite.rs, codex_store.rs, codex_segments.rs, agent_history.rs, agent_history/in_place.rs, agent_chats.rs, agent_pending_timers.rs and its seven CLI files, agent_resume_pinned.rs, agent_artifacts.rs, agent_exec.rs, google_chat/replay.rs, opencode_session.rs.
- Elsewhere: services/checkpoints/{mod,restore,snapshot,install,store,worker}.rs, commands/{checkpoints,agent_prompts,timer}.rs, services/timer_lease.rs, services/mobile_control/scheduler.rs, services/mcp/schedule_mcp.rs, services/remote/agent_host_move.rs, services/remote/remote_transcript.rs with its opencode, agy, codex and holders files.
- Frontend: src/stores/activity.ts; src/lib/agents/{idleDelivery,submitLanding,scheduledAgentInput,limitHandoff,agentTabStop,agentTabStopMarks,freshSubmit,liveCardGate,cliHandoff,phoneHolds,agentCronRun,dialogOnScreen,typedLanded}.ts; src/stores/agents/{agentTabStop,agentPrompts,agentContinue}.ts; src/components/layout/{AgentScheduleHost,TabMessagesHost,AgentContinueHost,AgentTabStopHost,CiWatchWakeHost}.tsx.

**Files read in part**
- codex_bind.rs (first half), claude_otel.rs (1–600), opencode_store.rs, google_chat.rs, prompt_blame.rs, cursor_session.rs and muse_session.rs with their hook files, antigravity_session.rs, antigravity_line.rs (150–298), copilot_session.rs (60–300), transcript_watch.rs (production part), claude_limits.rs, claude_token.rs (1–260), next_prompt.rs (1–760), agent_prompts.rs (1–600), agent_cli_handoff.rs (1–420), agent_hint.rs (560–680), token_stats.rs (store openers, Gemini and line reader), usage_stats.rs, remote_transcript/{copilot,muse}.rs, home_io.rs, launch_prep.rs, ssh_exec.rs, agent_home.rs, mobile_control/{host,headless}.rs, pty_bridge.rs, TerminalView.tsx (the scheduled-input registration only), agentCronReset.ts.

**Not read, or grepped only:** agent_features.rs, opencode_models.rs, most of token_stats.rs, the rest of agent_hint.rs, the request half of next_prompt.rs, agentCron.ts, agentClearUndo.ts, TabHelperHost.tsx, the phone-hold path in MobileBridgeHost, `git_hardened::checkpoint_git_command`. Reason: time; they are lower risk or belong to another reviewer.

**Synthetic checks run** (scripts in `work/07/`)

| Check | Script | Result |
|---|---|---|
| Truncate `<db>-shm` while a read-only reader queries a WAL store | `sqlite_shm.py`, `bundled_ro.py` + `poc.c` | Reader dies of SIGBUS after about 0.11 s, 3 of 3 runs |
| FIFO planted as `<db>-journal`, `-wal` or `-shm` | `sqlite_fifo.py`, `bundled_ro.py` | Open/query blocked for the full 8 s watched. `-journal` at mode 0600; `-wal` and `-shm` at mode 0400. A `-wal` FIFO at 0600 did not block |
| Hot journal naming an outside file as super-journal | `superjournal.py` | **Negative**: the outside file is not deleted |
| Quadratic parsers, copied to Python | `quad.py` | See F07-7 |

`poc.c` was built with `gcc` from the bundled SQLite source (3.54.1), using the same open flags as `agent_sqlite::open_read`. It is not the app's own code. The other SQLite runs used Python's 3.46.1.

## New findings

### F07-1 An agent can crash the whole app by truncating its store's `-shm` file — severity: medium — tier 3 — confidence: confirmed (mechanism; not run in the app) — platforms: Linux, macOS
- **What an attacker does.** A prompt-injected agent puts a WAL-mode SQLite store at a path the app reads in its scope home, such as `.codex/state_99.sqlite` or `.local/share/opencode/opencode.db`. It then truncates `<db>-shm` to zero in a loop. The next read by the app hits a mapped page that no longer exists, and the kernel kills the app.
- **Path.**
  - `agent_sqlite::open_read` (services/agent/agent_sqlite.rs:39–49) checks only the main file (`file.open_read()`, line 40), then SQLite opens the path and maps `-shm` itself.
  - Callers: codex_store.rs:79, opencode_store.rs:79 and :146, cursor_session.rs:278, google_chat.rs (`open_read`), token_stats.rs:825 and :1467, agent_pending_timers/opencode.rs:21 and muse.rs:34. `agent_history/in_place.rs:421–429` opens read-write with the same gap.
  - Reached by the Chat and Reader polls, resume checks at spawn, the once-a-minute stop sweep, the usage recap, and `agent_auth::flag_wellknown_databases_in` (agent_auth.rs:1595), which opens the OpenCode store of every home.
  - crash_log.rs:163–170 handles SIGBUS by logging and dying; it does not recover.
- **Why existing defences do not stop it.** Gap 49's hardening (no-follow, regular-file check, schema flags, deadline) covers the main file and SQL work. The fence must leave the agent home writable. A memory fault is neither an SQL error nor a Rust panic.
- **Impact.** Every tab and terminal in the window is lost. It can repeat after restart for as long as the agent, or a tmux session it left running, keeps truncating.
- **Suggested fix.** Never map a file an agent can write. Read a private copy of the database and its `-wal`, without `-shm`, as `agent_history::snapshot_for_export` already does, under a size cap. This also closes F07-2. Setting `PRAGMA locking_mode=EXCLUSIVE` before the first read keeps the index in heap memory, but it takes locks the CLI would notice.

### F07-2 A FIFO as a SQLite side file parks reader threads for good (gap 49 is not fully closed) — severity: medium — tier 3 — confidence: confirmed (mechanism; pool exhaustion not run) — platforms: Linux, macOS
- **What an attacker does.** The agent leaves a valid store and creates `<db>-journal` as a FIFO. Each read by the app blocks inside `open()` forever.
- **Path.** Same openers as F07-1. The five-second deadline (agent_sqlite.rs:46–47) is a progress handler and cannot interrupt a blocked `open()`. `bounded` (agent_sqlite.rs:73–82) gives up after 3 s but leaves its thread behind. It wraps only spawn resolution (agent_session.rs:71) and the two stop-sweep commands (commands/agents.rs:2104, 2120).
- **Why existing defences do not stop it.** The FIFO guard added for gap 49 looks at the main file only.
- **Impact.** Unbounded readers (the transcript poll) each park a blocking-pool worker. Once the pool is full, every command that uses it hangs. The bounded callers leak one thread per call.
- **Suggested fix.** The private copy from F07-1, made with `home_io::open_regular`. A smaller step is to `lstat` the three side names through the same `HomeDir` handle and refuse anything that is not a regular file; that leaves a race.

### F07-3 With no window open, a due prompt is typed into an approval dialog — severity: medium — tier 1 — confidence: confirmed by reading, not run — platforms: Linux, macOS (tmux)
- **What an attacker does.** Injected content makes an agent ask permission for a harmful action. The user has a scheduled prompt for that tab, or holds a phone prompt for it. The phone sidecar types the prompt plus Enter, and Enter accepts the highlighted choice.
- **Path.**
  - `ready` (services/mobile_control/scheduler.rs:236–249): with no turn record, 30 s without output counts as idle (`HOOKLESS_QUIET_SECS`, line 75). A waiting approval menu is quiet.
  - `queueable_while_busy` (256–265): `Working` is enough for a phone-held prompt.
  - The delivery loop (620–641) calls `deliver_claimed` (650), which calls `runner.deliver` (661). `Runner::screen` exists (335, 390) but nothing on this path calls it.
- **Cases.**
  1. CLIs with no turn hooks (Cursor, Gemini, Qwen, Grok, Droid, custom agents).
  2. CLIs with turn hooks but no permission event (Muse, older Antigravity, Codex with an untrusted permission hook), for phone-held prompts.
  3. A restarted session sitting on a trust or resume dialog.
  4. An agent that writes `done` into its own `.turn` record.
- **Why existing defences do not stop it.** The window path checks the live screen for a dialog; the headless port did not carry that check over. The turn record is written by the agent.
- **Impact.** An approval the user never gave. The fence still holds, so the reach is what the CLI's own prompt was guarding inside it. Preconditions: Mobile host on, no window open, local tmux tab, a prompt due or held. Which choice Enter takes depends on the CLI and was not tested.
- **Suggested fix.** Read `runner.screen()` just before `deliver`, refuse while a dialog is shown, and refuse when the screen cannot be read. For CLIs without hooks, require a recognised empty input box.

### F07-4 The pending-timer check reads an agent's log with no size limit — severity: medium — tier 1 to 3 — confidence: confirmed by reading, not run — platforms: all
- **What an attacker does.** The agent makes its session log a huge sparse file with no newline. The app reads it into one buffer until memory runs out.
- **Path.** `AgentTabStopHost.tsx` `finalChecks` → `agent_tab_pending_timer` (commands/agents.rs:2118) → `log_pending` (agent_pending_timers.rs:130–149) → `read_until` with no cap in claude.rs:41 and in `marked_records` (agent_pending_timers.rs:161).
- **When it runs.** The stop sweep is on by default (30 live tabs, 120 idle minutes or low memory; `src/lib/agents/agentTabStop.ts:13–20`). The check comes last, for a tab already picked to be stopped whose conversation is resumable.
- **Why existing defences do not stop it.** `open_read` refuses links and FIFOs but not size. `bounded(3 s)` stops waiting; the thread reads on, and the next sweep starts another.
- **Also.** `calls.keys().any(|id| text.contains(id))` (claude.rs:48) costs calls × lines, so an ordinary-sized crafted log can also keep a core busy.
- **Impact.** The app is killed for memory, or several threads spin. New code (commit `c35f5110d`), same class as gap 146.
- **Suggested fix.** Read through `take(cap)` with a per-record limit, as `agent_transcript/steps.rs::step_output` does, treat an over-cap log as "timer pending", and look up `tool_use_id` in the map after parsing.

### F07-5 An agent can push its own earlier checkpoints out of the history — severity: low — tier 3 — confidence: confirmed by reading, not run — platforms: all
- **What an attacker does.** After damaging files, the agent flips its `.turn` record between `working` and `done`, or writes large new files. Old snapshots are dropped, and with them the state the user would restore.
- **Path.** `on_turn` → `kind_for` (services/checkpoints/mod.rs:347–353) → `snapshot_locked_with`, which appends a row even when the tree has not changed (snapshot.rs:114–143). `retained` keeps the newest `MAX_ROWS` = 300 (mod.rs:648–661); `cap_locked` drops the oldest quarter past the 2 GiB cap (716–738).
- **Why existing defences do not stop it.** The store is hidden from the fence, but its triggers and its contents come from the agent. Only `pre-restore` rows are protected.
- **Impact.** Loss of the recovery points the feature exists for. Experimental and off by default, hence low.
- **Suggested fix.** Write no row when the tree equals the last snapshot, limit snapshots per tab per minute, and thin by age (keep some per hour and per day) instead of newest-first.

### F07-6 An agent-written mode record can start an unfenced host Claude without permission prompts — severity: low — tier 4 — confidence: confirmed by reading, not run — platforms: all
- **What an attacker does.** A fenced agent writes `bypassPermissions` into its tab's `.mode` record. When the user moves that tab to a remote host, Claude starts there with that mode.
- **Path.** `read_live_mode_for` (agent_session.rs:2151) → allowed by `is_permission_mode` (2141–2146) → `reapply_mode` adds `--permission-mode` (482–493) → `host_side_resume` keeps all other arguments (services/remote/ssh_exec.rs:698–714).
- **Why existing defences do not stop it.** The whitelist blocks option injection, but `bypassPermissions` is on it. Locally the fence bounds the effect; a remote host has no fence.
- **Impact.** Injected history, which moves with the tab, resumes on the host account with no prompts. It needs an explicit move, and the CLI may show its own warning first (not checked).
- **Suggested fix.** When the spawn target is a remote host, carry over only `default`, `plan` and `acceptEdits`, unless the user chose the mode in the app.

### F07-7 Quadratic parsers on agent-written transcripts — severity: low — tier 2 to 3 — confidence: confirmed by reading and timing of copies — platforms: all
Same class as the fixed gaps 182 and 187, at sites those fixes did not cover.

| Site | Shape | Measured (Python copy) |
|---|---|---|
| `claude_rewound` / `abandon` / `branch_start` (agent_transcript/rewound.rs:41–101) | Many prompts with a null parent: each re-parses every earlier line | 500 prompts, 65 KB: 124,750 parses. 1,000: 499,500. 2,000, 260 KB: 1,999,000 in 2.2 s |
| `collapse_pasted_blocks` (agent_session.rs:1665–1690) | Text crafted against its repeated `find` calls | 256 KB: 0.014 s. 1 MB: 0.24 s. 4 MB: 5.1 s |
| `workflow_transcript` (agent_transcript.rs:1258) | `ids.iter().position` per result over a 32 MiB journal | Not timed |
| `scan_own_history_start` (agent_transcript.rs:1386–1398) | Not quadratic: reads a whole sparse rollout with no byte cap, again on each changed read, while unsettled | Not timed |

- **Impact.** `claude_rewound` runs on every changed read of a Claude tab. A 6 MiB tail (`TAIL_BYTES`, agent_transcript.rs:59) holds roughly 50,000 such prompts, about 10^9 parses. My estimate is minutes or more per read in Rust; that was not measured. Each read holds a pool worker.
- **Suggested fix.** Parse each line's link once into an index and walk it in one pass; use a map for workflow ids; cap the bytes of the ordinal scan.

### F07-8 Unbounded queue and event per hook-record write — severity: low — tier 3 — confidence: plausible (flood not run) — platforms: all
- **What an attacker does.** The agent rewrites its `.turn`, `.mode` or `.src` record in a tight loop.
- **Path.** File watcher → unbounded `mpsc::channel` (agent_turn.rs:1404) → `resolve_event`, `resolve_roll_event`, `resolve_mode_event` (486–517) → an event to the window.
- **Impact.** Memory growth and a busy window; other tabs' turn states lag.
- **Suggested fix.** Coalesce by path, as `transcript_watch.rs`'s `Debouncer` already does.

## Status of recorded gaps in this area

"Fixed" below means the fix is present in the code I read; none was tested live.

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 14, 29, 33, 55, 84, 92, 93, 95, 118, 119 | fixed | fixed | agent_session.rs, agent_host_move.rs, remote_transcript.rs |
| 49 | fixed | **reopen**: main file guarded, side files not | agent_sqlite.rs:40–41; F07-1, F07-2 |
| 77 | fixed | fixed | services/agent/ readers |
| 115 | fixed | fixed: handle walk, exclusive temp file, rename | services/checkpoints/restore.rs |
| 127 | medium, open | still open | snapshot.rs:274 (`git add -A` by path); store.rs:222–228 checks the folder once |
| 140 | low, open | still open | src/lib/agents/liveCardGate.ts (`answerableByNumber`) |
| 141 | low, open | still open, **understated**: a new forged limit record each turn changes `limitKeyOf`, so "continue" can repeat about every 2 minutes with no total limit | src/components/layout/AgentContinueHost.tsx:126, 178, 329 |
| 144 | low, open | still open | claude_otel.rs: no connection cap or header deadline, no limit on model names |
| 146 | low, open | still open, **more sites** (see hardening notes and F07-4) | `HomeFile::read` in home_io.rs |
| 147 | low, open | still open | agent_home.rs:442 `std::fs::write(home.join(SEEDED_MARKER))` |
| 177 | low, open | open; not re-tested | src/lib/agents/dialogOnScreen.ts |
| 182, 186, 187 | fixed | fixed at the recorded sites; siblings in F07-7 | agent_changes.rs, agent_changes/shell.rs, google_chat/replay.rs, agent_transcript/steps.rs |

## Threat-model rows that are stale, false or missing

| `docs/threat_model.md` line | Problem |
|---|---|
| 237 (gap 49) | Says fixed; side files are unguarded |
| 424 (gap 141) | Understates how often a forged record can repeat "continue" |
| 607 Scheduled agent prompts | Does not say that delivery without a window has no dialog check (F07-3) |
| 639 A host tab's conversation | Still points to gap 84 as a limit, though 84 is fixed |
| 647 Tab archive | Still marked as a warning for gaps 118 and 119, both fixed |
| 712 Restore a checkpoint | Residual about overwriting with no undo copy is stale: such files are refused (`NO_UNDO`, restore.rs:288, 407). History eviction (F07-5) is missing |
| 734 Move an agent tab | Says whole files are read into memory (gap 84, fixed). Omits the permission mode moving with the tab (F07-6) |
| 747 Move or rename a project folder | Does not say the app opens agent databases read-write (`in_place.rs:421`) |
| Missing | No row covers memory-mapped SQLite side files, or the pending-timer reader |

## Invariants checked

| Invariant | Result |
|---|---|
| Session state stays outside the project folder | Holds for records, schedules, prompt history and checkpoints |
| Hook scripts are app-owned; hooks are registered only in agent homes | Holds |
| Root and Host records cannot be written from a fence | Holds; hooks write only in the scope's slice |
| Stored ids do not become options | Holds for OpenCode (`ses_` + base62), Copilot, Antigravity and host resume (strict UUID). Weak for Claude `/clear` undo and Codex: `is_uuidish` accepts `-c` |
| Agent-written data cannot direct a prompt to another tab | Holds: schedule_mcp targets the calling tab by token; tab messages and CI wake use app-held bindings |
| Text is not typed while a dialog is shown | **Fails** without a window (F07-3); in the window it holds only for a pane that is shown |
| Destructive moves are recoverable | Holds for conversation moves, which never replace a file. Checkpoint history can be evicted (F07-5) |
| Agent secrets go only through carriers from a fixed list | Holds (agent_exec.rs `targets`) |
| Suggestions and hand-off files treat transcripts as data | Holds: one inert line, never sent by itself; quoted in fences longer than any backtick run |

## Hardening notes (not vulnerabilities)
- Use `is_uuid_shaped` in place of `is_uuidish` in `cleared_session_in` (agent_session.rs:2052), agent_session.rs:2130 and 2262, and codex_bind.rs:171, 217 and 289.
- Uncapped `HomeFile::read()` sites beyond those gap 146 names: opencode_session.rs `register_in_home`, copilot_session.rs:273, agent_hint.rs `write_if_changed`, cursor_session/hook.rs, muse_session/hook.rs, antigravity_session.rs, agent_global.rs, and agent_auth.rs, whose keeper polls every 5 s (line 79). A default cap inside `HomeFile::read` would close all of them.
- In the window, a hidden pane has no `liveScreen` (TerminalView.tsx), so the dialog check is skipped and the turn record alone decides. `attentionFor` (src/stores/activity.ts:1050–1104) ignores the screen once the record says `done`.
- No dialog check runs between a scheduled prompt's prefix commands and its message.
- Turn, roll and mode records are accepted by tab id from any project's slice (agent_turn.rs:486–517). An attacker would need another tab's random id. Checking the slice against the tab's scope is cheap.
- `in_place.rs::open_in_home` sets no deadline and does not refuse views, unlike `open_read`.
- `list_my_schedules` tells an agent when the user's prompts will fire, which helps it time F07-3.

## Second pass

Same tree, `cdc8abfad`. Read-only; the app was not run. "agent/" below means `src-tauri/src/services/agent/`.

**Read whole now:** agent_features.rs, token_stats.rs (production code), agentCron.ts, agentCronReset.ts, agentClearUndo.ts, TabHelperHost.tsx, TabMessagesHost.tsx, CiWatchWakeHost.tsx, phoneHolds.ts, idleDelivery.ts, scheduledAgentInput.ts, freshSubmit.ts, agentPermissionMode.ts, checkpoints/restore.rs and install.rs, and the production code of transcript_watch.rs, antigravity_line.rs, agent_exec.rs, opencode_session.rs and copilot_session.rs. Also the phone-hold path in MobileBridgeHost.tsx, `checkpoint_git_command` with its helpers (services/git/git_hardened.rs:660–815), and the staging half of checkpoints/snapshot.rs.

**No new problem found in:** agent_features.rs, opencode_models.rs (1–330: no agent-writable input), agentCron.ts, next_prompt.rs (its text is never sent by itself), antigravity_line.rs, transcript_watch.rs.

### Checks run
In `work/07/`, a small C program (`gencol.c`) against the same bundled SQLite (3.54.1). It repeats the flags, 64 MiB value limit and 5 s progress deadline of `agent_sqlite::open_read`.

| Database | Query, as in the app | Result |
|---|---|---|
| `b.db`, 40 KB | `descendant_threads` | 70 rows, 19.6 GiB of text copied in 5.5 s |
| `a.db`, 688 KB | `codex_db_threads` | 356 rows, 19.9 GiB copied in 5.1 s |
| `b.db` | `spawned_threads` (has `ORDER BY`) | refused by SQLite: "string or blob too big" |
| `d.db`, 12 KB | `archived` of one thread | still running when killed at 20 s; the deadline did not fire |
| `e.db`, 8 KB | OpenCode `wellknown:sources` value | same, killed at 20 s |
| `d.db` | the type check in `only_tables` | passes at once |

The check freed each copy; the app keeps them. While building an earlier `d.db`, one such function call ran for about 4 hours on one core before I stopped it.

### F07-9 A tiny agent database makes the app allocate about 20 GB — severity: medium — tier 2 to 3 — confidence: confirmed (mechanism; not run in the app) — platforms: all
- **What an attacker does.** The agent replaces a store in its home with one whose text columns are virtual generated columns, such as `printf('%.*c', 60000000, 'x')`. The file stays tiny; every value read is 60 MB.
- **Path.**
  - `only_tables` (agent/agent_sqlite.rs:59–68) refuses views but not generated columns. `Limits::STORE` allows 64 MiB per value and has no total.
  - `query_spawned` (agent/codex_store.rs, `MAX_SPAWNED` 500 rows) collects up to five text columns a row. `descendant_threads` is called from agent_transcript.rs:843, 1053 and 1308.
  - `codex_db_threads` (services/token_stats.rs:824) collects up to 20,000 rows. The usage recap runs it over every home.
  - Same shape, not timed: `v2_messages` in agent/opencode_store.rs (row limit, then unlimited `session_part` rows), its `children` and `descendants`, and the 5,000-row batches in token_stats.rs.
- **Why existing defences do not stop it.** The deadline stops the query after about 5 s, but the rows collected by then are already in memory. `trusted_schema=off` and defensive mode still allow built-in functions in generated columns.
- **Impact.** On a machine with less free memory than that, the app is likely to be killed, with every tab in it. It repeats each time the chat or recap is opened.
- **Suggested fix.** Refuse a store whose queried tables have generated columns (`pragma table_xinfo`, `hidden` 2 or 3). Add a total byte budget while collecting rows, and lower the per-value limit for each use. The budget is needed on its own: rows sharing overflow pages might give similar growth without generated columns (plausible, not tested).

### F07-10 One SQL function call outlives the read deadline — severity: medium — tier 1 to 3 — confidence: confirmed (mechanism; not run in the app) — platforms: all
- **What an attacker does.** Same trick, with a generated column that calls `instr()` on two very long strings.
- **Path.** The deadline (agent_sqlite.rs:46–47) is checked between SQLite steps, never inside a function call. Any query that selects the column is enough: `thread_archived` in codex_store.rs, or `wellknown_sources_in` in opencode_store.rs:145, which `flag_wellknown_databases_in` (agent/agent_auth.rs:1595) runs over all homes on a background thread.
- **Impact.** Each such read keeps one core busy for hours. Reads on the blocking pool lose that worker. Reads through `bounded` return after 3 s but leave the thread running, and at spawn the tab then starts fresh instead of resuming.
- **Why existing defences do not stop it.** See above. The private copy suggested for F07-1 and F07-2 does **not** help here.
- **Suggested fix.** Refuse generated columns, as in F07-9. Where that is not enough, read in a child process that can be killed.

### Corrections to the first pass
- **F07-1, F07-2, suggested fix:** a private copy closes those two only. F07-9 and F07-10 need the schema check as well.
- **F07-3, wider than written:**
  1. "Undo clear" from the phone with no window types `/resume <id>` plus Enter after only checking that the session exists (`apply_undo_plan`, services/mobile_control/headless.rs:1493–1496). No turn record and no screen is read. This one needs a tap on the phone.
  2. In the window, helper panes are mounted hidden, so `liveScreen` is null and `screenBlocked` answers "no dialog". A sleeping pane registers no `liveScreen` at all (TerminalView.tsx, the `parkPty` block near 2481).
- **F07-6:** see the trace below. Severity stays low.
- **"Text is not typed while a dialog is shown":** also fails for the cases above.

### F07-6 traced end to end
1. The hook writes `<tab id>.mode` in the scope's own records folder, which the fence mounts writable (agent/agent_fence.rs:1251–1257). The agent knows its tab id from its environment, so it can write the file itself.
2. `read_live_mode_in` (agent_session.rs) reads at most 64 KiB from a regular file and accepts one of six words: `default`, `plan`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`. The newest record wins.
3. `reapply_mode` (482–493) appends `--permission-mode <word>`, unless the tab's arguments already set a mode.
4. `host_side_resume` (services/remote/ssh_exec.rs) copies all arguments, and `exec_line` quotes each one.

**What an agent can set:** exactly one of those six words. No other option, value or shell text gets through.

**When it applies:** the move is a user action, on the desktop or from a paired phone (`move_tab_location`, services/mobile_control/host.rs). After it, every new start of that tab on the host applies the record again. Attaching to a session that still runs does not.

**What the user sees:** no warning at the move. The `agent-permission-mode` event feeds only a card for local-model tabs in `auto` (TerminalLocalAutoModeCard.tsx:21). `bypassPermissions` shows only where the CLI prints it: its own footer, and the Reader's mode chip, which reads that footer (statusLine.ts:184, TerminalReaderFacts.tsx:477). Whether the CLI asks for confirmation first was not checked.

**Not affected:** the root console's unfenced Host session. Its project id is null, so `read_live_mode_for` reads only the shared root folder, which no fence can write.

### Checkpoint restore, end to end (gap 115)
| Question | Answer |
|---|---|
| What may it write? | Only paths in git's own diff between the two snapshots; paths from the window can only narrow that list. Written to a new temporary file opened without following links, then renamed in |
| What may it delete? | One file by name through an open folder handle, and folders that are already empty. Never a tree |
| What does it follow? | No links on Unix: the target is walked from `/` handle by handle, and links are recreated, not followed. Windows works by path with a re-check, as documented |
| Can it lose data? | A snapshot is taken first; a file that cannot be saved is refused (`NO_UNDO`, restore.rs:288, 407) |
| Can the project run code through its git? | No. The store's own repository, work tree and index are pinned; hooks, fsmonitor, attributes, user config and prompts are off |

**Write side of 115: holds on Unix. Read side (gap 127): still open.** `git add -A` (checkpoints/snapshot.rs:274) walks the project by path, and the link check before it runs once. A folder swapped for a link in between puts outside files into the snapshot. The snapshot a restore takes first has the same gap.

### Table 1. Host-side readers of agent-writable files

"Regular" means opened without following a link at the name and only if it is a regular file.

| Reader | Path comes from | Id check | Opened | Limits | Thread |
|---|---|---|---|---|---|
| Session, source, resume, mode and turn records (agent_session.rs, agent_turn.rs) | tab id, or the watched file's name | tab id: strict UUID. Recorded id: `is_uuidish` (weak) | `read_record`, regular | 64 KiB | spawn thread, turn watcher, blocking pool |
| Claude and Codex transcripts (agent_transcript.rs) | recorded id; Codex rollout path from its store, kept under the sessions root | session exists; name ends in the thread id | `open_regular` | 6 to 64 MiB tail | blocking pool |
| Tool output (agent_transcript/steps.rs) | same transcript | `call_id_ok` | `open_regular` | 64 MiB, 16 MiB per record | blocking pool |
| Workflow journal (agent_transcript.rs:1217) | folder of the session | name match | `open_regular` | 32 MiB | blocking pool |
| Codex history before the tail (`scan_own_history_start`, 1362) | same rollout | as above | regular | **no byte limit** | blocking pool |
| Changed files, artifacts, chat lists (agent_changes.rs, agent_artifacts.rs, agent_chats.rs) | session folder | UUID or single name | regular, or folder handles | 64 MiB; 1 MiB; head and tails | blocking pool |
| Codex segments and header (codex_segments, codex_bind.rs) | recorded ids | UUID; `is_uuidish` in codex_bind.rs | regular | 4 MiB and 1 MiB per header | blocking pool, bind thread |
| Cursor, Antigravity, Muse, Copilot stores | folder listing | UUID | handles; regular | 128 MiB; row limits; 64 MiB; capped | blocking pool, spawn thread |
| **SQLite stores**: Codex, OpenCode, Cursor, Antigravity, Muse, and the token recap | fixed names in the home | bound as SQL parameters | main file regular; **side files by path** | 64 MiB per value, 5 s; **no total** | blocking pool, spawn thread, a background thread |
| Database during a folder move (agent_history/in_place.rs:421) | home walk | none needed | no-follow, **read-write**; side files by path | **no deadline** | blocking pool |
| **Pending timers** (agent_pending_timers.rs `log_pending`, `marked_records`) | recorded session | per CLI | regular | **none** (Vibe: 4 MiB) | `bounded` thread |
| Token recap logs (token_stats.rs) | home walk | none needed | regular | 1 MiB per line, 512 MiB per scan; **name listings unlimited** | blocking pool |
| Remote transcript copies | host's id, single-component name | UUID | copy in the app's own folder | 512, 256 and 64 MiB | async, then pool |
| Agent feature lists (agent_features.rs) | fixed names | names cleaned | handles, regular | 8 MiB, 300 names | blocking pool |
| Config, hooks and login files | fixed names | none needed | handles, regular | **mostly none**, see below | spawn, keeper every 5 s |

**All readers without a limit or without a full regular-file check:**
1. SQLite side files (`-wal`, `-shm`, `-journal`): every `open_read` caller, plus in_place.rs:421. F07-1, F07-2.
2. SQLite results: no total size, and no limit on one function call. F07-9, F07-10.
3. Pending-timer logs: F07-4.
4. `scan_own_history_start`: F07-7.
5. `HomeFile::read()` without a cap (home_io.rs:575):
   - agent_auth.rs:244, 650, 959, 996, 1445, 1656, 1718
   - agent_session.rs:2635, 2972, 2983, 3894, 4061
   - agent_home.rs:852, 889, 925
   - agent_global.rs:149, 174, 234, 339
   - agent_hint.rs:485, 596
   - copilot_auth.rs:133, 282; copilot_session.rs:273; opencode_session.rs:257; antigravity_session.rs:211
   - muse_session/hook.rs:161; cursor_session/hook.rs:95; assistant.rs:797; agent_fence.rs:1755
   - remote/agent_host_move.rs:416
6. Folder listings without a cap: `HomeDir::names()` in token_stats.rs, and `read_dir` in codex_bind.rs, copilot_session.rs, codex_store.rs and agent_transcript.rs.

Two changes would cover most of this list: a default cap inside `HomeFile::read`, and one guarded SQLite reader (private copy, no generated columns, total byte budget).

### Table 2. Automatic writes into a tab

Window gate `idleForDelivery` (src/lib/agents/idleDelivery.ts:47): pane ready and quiet for 1.2 s, turn `done` for 3 s, no draft, not busy, no pending decision. `ready()` adds "no picker, no dialog on screen" (scheduledAgentInput.ts, `registerScheduledAgentInput`), but only for a pane that is shown.

| Write | Settled turn | No dialog on screen | No approval pending | Gap |
|---|---|---|---|---|
| Scheduled prompt, window (AgentScheduleHost.tsx:460, checked again after the claim) | yes | shown pane only | yes, from hooks or output | no re-check between prefix commands and message |
| Scheduled prompt, no window (scheduler.rs, `ready`) | yes, or 30 s quiet without hooks | **no** | hooks only | F07-3 |
| Phone hold, window (`queueableWhileBusy`) | not wanted | shown pane only | yes | hidden pane relies on hooks |
| Phone hold, no window (`queueable_while_busy`) | not wanted | **no** | hooks only | F07-3 |
| Auto-continue (AgentContinueHost.tsx, `holdOf`:223, send:398) | **no turn check**; a limit notice waives "busy" | shown pane only | yes | gap 141 |
| Tab message wake, CI wake, markup answer, phone edit, "send at limit" | through the scheduled prompt | same | same | same as rows 1 and 2; the notice text is fixed by the app for the two wakes |
| Helper notice (TabHelperHost.tsx:35) | yes | **never**: pane is hidden | hooks or output | hookless helper CLI on a dialog |
| Opening prompt of a new tab (TerminalView.tsx, `typeWhenReady`) | no turn yet | **trust dialog only**, and only if the pane has a terminal; types after 5 s regardless | no | a hidden new tab relies on the backend trust probe, which covers Claude only |
| Repeat Enter for a dropped submit (freshSubmit.ts, up to 3) | stops once a turn begins | **no** | yes | stops if the user typed |
| Undo clear, window (`submitScheduledAgentCommand`) | no, `ready()` only | shown pane only | **no** | user click |
| Undo clear, no window (headless.rs:1493) | **no** | **no** | **no** | tap on the phone |
| Steering and Chat sends | not wanted | shown pane only | `ready` or `started` | user action; gap 140 for number answers |
| Wake of a stopped tab | relaunch only, types nothing | not needed | not needed | none |

Limit handoff opens a new tab through a dialog the user confirms, so it is the "opening prompt" row.

**Common cause:** the dialog check reads the visible terminal in the window. Anything hidden, asleep or without a window falls back to a turn record the agent can write. One backend check of the tmux screen just before typing would cover the scheduled, held, helper and undo cases for tabs that run in tmux.

### More hardening notes
- The usage recap keeps every distinct model name it ever saw in `token_stats.json`, with no limit, and parses an old Gemini log of up to 64 MiB in one piece.
- A Codex or Gemini trust dialog highlights "trust". An opening prompt typed into a hidden new tab could accept it (plausible, not tested).

### Still not read, or only in part
- Only the start or the parts named above: agent_cli_handoff.rs (from 420), agent_prompts.rs (from 600), agent_hint.rs, muse_session.rs, antigravity_session.rs, claude_token.rs, claude_otel.rs, usage_stats.rs, home_io.rs, opencode_store.rs, launch_prep.rs, ssh_exec.rs, agent_home.rs, headless.rs, host.rs, TerminalView.tsx, MobileBridgeHost.tsx.
- Not read: the end of prompt_blame.rs, opencode_models.rs from 330, the ends of the Copilot and Muse remote transcript readers, AgentCronHost.
- In Table 1, rows for files covered in the first pass were not re-read line by line.
