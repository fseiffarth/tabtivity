# Tab coordination — build handoff

Plan: `docs/tab_coordination_plan.md`. One section per agent step, written by
the agent that ran it: commits, deviations from the plan, gotchas, gate status
with test counts, and "Flagged for user". Shared-file edits a parallel agent
left for the merge (i18n dictionaries, file maps, `command_class`,
`untested.ts`) are listed under "For the merge".

## I1 backend core (plan steps 1–5)

Branch `tab-coord-i1` (based at `fc0f885a6`), worktree
`.claude/worktrees/agent-a615fd8240dfb26a4`. Never run live; every gate green
at each commit.

### Commits

1. `8cc52a664` refactor(tabs-mcp): split tabs_mcp into identity and store modules (no behaviour change)
2. `2bbf458c0` feat(tabs-mcp): persist messages in the project's session state
3. `0a9810cca` feat(tabs-mcp): message kinds, the board and bounded rounds
4. `999b701a3` feat(tabs-mcp): show a sibling's turn state and activity in tabs_list
5. `6baa33e30` feat(tabs-mcp): file claims and a changed-files read for agent tabs
6. `2713f78be` feat(tabs-mcp): tell agents about kinds, claims and the board

Modules (`services/mcp/tabs_mcp/`): `identity.rs` (Class, Binding + `Launch`,
handles), `persist.rs` (file, ops, life), `store.rs` (world, commit, claims,
rounds), `awareness.rs`, `claims.rs`, `files.rs`, `tests.rs` (67 tests;
`cargo test -p tabtivity --lib` 7340 passed, 23 ignored; vitest of the touched
files 42 passed; `gates.sh` prints no counts, only PASS).

### Tool replies as built (`/mcp/tabs`, all strict: `additionalProperties:false`)

- `tabs_list {}` → `{status:"ok", self:{handle,label,claims:[…],claimNote?},
  tabs:[{handle,label,cli,claims:[…],claimNote?,state?,activity?}],
  rounds:{used,max}}`. `state` is `working|decision|done|idle`; `state` and
  `activity` are absent (never empty) without a reading.
- `tabs_send {to: "t_<16hex>"|"all", text, replyTo?}` → `{status:"queued", id}`.
- `tabs_inbox {ack?}` → `{status:"ok", notice, messages:[row…≤10], unread}`;
  row: `{id, sentAt (RFC 3339), from:{kind:"tab",handle,label}|{kind:"user"}|
  {kind:"host"}, text?, board?:true, replyTo?}`. A host row has no `text`: its
  event fields are flattened in (`event:"claim_conflict"`, `tab` = handle plus
  `label`, `paths:[…]`).
- `tabs_claim {paths:[≤20], note?}` → `{status:"ok", claims:[…cleaned],
  conflicts:[{handle,label,paths:[…],why:"claimed"|"changed"}]}`. Replaces the
  whole claim, `[]` releases. Four hours from the last call; ends at the
  sweep after the saved tab left the layout, kept across a respawn. The
  earlier claimant gets a `claim_conflict` host event (marker, no wake).
- `tabs_files {}` → `{status:"ok", self:{changed?:[…]}, tabs:[{handle,
  changed?:[…]}], overlaps:[{path,handles:[…]}], partial?:true}`. `changed`
  absent means no reading (uncovered CLI, remote project, `git status`
  failed). 50 files per tab, 10 s cache per tab, 3 s per call.
- Categories: `invalid`, `too_large`, `not_found`, `self`, `inbox_full`,
  `budget` (+`retryAfterSecs`), `off`, `unavailable` (also an unreadable
  mailbox file). Budgets per saved tab per hour: 30 sends, 10 board posts,
  60 claims, 30 file reads, 120 list/inbox.
- `root_mcp_security::tool` rows: all five served to `Caller::Tabs` only;
  `tabs_list` and `tabs_files` read-only (`tabs_mcp::is_read_only`).

### Window commands as built (class `client`, all in `commands/tabs_mcp.rs`)

- `tabs_mcp_traffic(scope, tabId?)` → `MessageView[]` camelCase:
  `{id, kind:"tab"|"user"|"host", fromTab, toTab ("" = none/board), board,
  class, sentAt, sentAtMs, replyTo?, text, event?, depth, readBy:[tabIds],
  read}`. Rejects `unavailable` when the file cannot be read.
- `tabs_mcp_post(scope, toTabId?, text)` → `{notice, scheduleTargetIds}`;
  window queues the notice per target. Refusals `off`, `invalid`,
  `too_large`, `not_found`, `inbox_full`, `unavailable`.
- `tabs_mcp_board(scope)` → `{available, held, round, maxRounds,
  claims:[{tab,class,paths,note?,atMs}]}` (claims of live tabs only).
- `tabs_mcp_hold(scope, hold)`; `tabs_mcp_deliver`, `_wake_claim`, `_clear`,
  `_human_input` as before (`_human_input` also ends Stop).
- TS: `src/lib/window/tabsMcp.ts` (`postTabMessage`, `tabMessagesBoard`,
  `holdTabMessages`, `TabMessagesClaim`).

### Deviations from the plan, with reasons

- Stored message has a top-level `class` (a user or host message has no
  sender class to derive it from). `MessageView` uses `""` for none instead of
  `null`, so the existing fold code keeps compiling.
- `traffic`/`traffic_in` return `Result` (`unavailable`), not a bare list.
- Board over its 50-post cap evicts the read-by-all post first, else the
  oldest post, and never refuses the poster.
- `host_claim_in` (Deliver) also obeys the depth rule and the hold, so a host
  chain stops at six hops too; Deliver while held works and resets that tab's
  depth.
- `Launch` (uid, session id, cwd, since) rides on `Binding`, not `Member`:
  `Sender::binding` rebuilds one from a stored sender with `Launch::default()`.
- `claims` also persisted with `note`; `StoredClaim.note` added.
- `discovery::fresh_since_of(&TabEntry)` added (pub(crate)) instead of making
  the private `SavedTab` reachable.
- Tabs lane request pool: 4 slots (`TABS_REQUESTS`) with a test that a held
  pool leaves Agent/Helper/Marker/Scheduler calls admitted.
- No `UntestedTag` call site was added (the lane has no UI of its own); the
  existing `tabs.mcp.lane` row text was widened instead. Help paragraph is in
  `docs/help/agent-clis.md`.

### Gotchas for the next agents

- Cockpit and tabs grants each mint a spawn nonce; `grant_tabs` copies the
  live cockpit session's nonce into the tabs seat (`cockpit_spawn_of`) or a
  sibling's activity would never match. With the cockpit lane off there is no
  activity at all (nothing published), which is correct.
- Claims leave only at the sweep: `sweep_with(alive, exists, now)` takes an
  `exists(&Binding)` closure (production: `workspace::read_tab_in`, anything
  but `TAB_NOT_FOUND` counts as present). `sweep()` is driven by the window's
  timer, so a closed tab's claim may stand until the next tick.
- Messages, claims and `held` are keyed by saved tab id; handles are HMACs per
  process. Anything new shown to a user must go by tab id, to an agent by
  handle.
- Helper sessions (step 7): `post_host_event(state, scope, tab, event, now,
  alive, mark)` is public for them; `Pending::{Wake,Deliver,Host}` kept.
- Hooks (step 8): `enrol` leaves the hook marker for a tab with unread mail;
  host events and board posts only leave the marker, never a wake.
- Container tabs (step 10): `Launch::of_spawn` reads the saved tab through
  `workspace::read_tab_in`; a container tab has no `agent_changes` reading
  yet, so `tabs_files` gives it no `changed`.
- Tests share process-wide stores and clocks: take `serial()` in new tests.
- `files::probe` runs `git status` through `chat_uncommitted::probe`
  (hardened git); the per-tab slot lock serialises runs per tab. The 3 s
  budget is checked before each tab's read, so one slow read can overrun it.
- Remote projects: `tabs_files` returns no `changed` (remote target).

### Gate status

`scripts/gates-job.sh` all green at every commit above (clippy x3, `cargo
test -p tabtivity -p app-serverd`, daemon-lib tests, `npm run lint`, `npm run
build`, vitest `--changed`, brand, whitespace). `npm run backend:stale` is
expected to say the running window predates the backend: it was never
restarted, by rule.

### For the merge

Shared files touched: `services/command_class.rs` (3 rows),
`src/lib/transport/commandClasses.ts` (regenerated), `lib.rs` (3 handlers),
`docs/filemap_backend.md` (tabs_mcp rows), `src/lib/untested.ts`
(`tabs.mcp.lane` text only), `docs/help/agent-clis.md` (one section),
`docs/context/tab_messaging_mcp.md` (State section), `src/lib/window/tabsMcp.ts`,
`CockpitMessages.tsx` (fold filtered to tab kind), `LanternQuay.tsx`
(`lastSenderTo` skips a message with no sender).

### Flagged for user

- Nothing here ran live: the persistence, claims, files read and the wake
  chain were only tested with fakes. First live check: two Claude tabs, one
  claims `src/`, the other claims `src/a.ts` and sees the conflict.
- `tabs_files` reads agent transcripts and `git status` on every uncached
  call (10 s cache, 30 reads an hour per tab): the cost of a many-tab project
  is unmeasured.
- Agent-written text (labels, activity lines, claim notes) reaches siblings:
  cleaned of control and invisible characters and bounded, but still agent
  text; the server text says to weigh it as a colleague's note.

## I4 delivery and phone (plan steps 8, 9)

Branch `tab-coord-i4`, from `f0c19809f` (I1). Worktree
`.claude/worktrees/agent-a203ac9e7eeed3a15`.

### Commits

1. `46a8abaaf` test(verify-cli): probe whether hook output reaches the model mid-turn
2. `f6ff6044f` feat(tab-messages): mid-turn and next-prompt hints through each CLI's hook, behind its probe
3. `23661f90f` feat(mobile): read-only Board route for the phone, from the saved messages file
4. `41b492fe9` feat(mobile-web): Board sheet in the project drawer, read-only
5. this handoff (docs only)

### Probe table (stub harness, `scripts/verify-cli/<cli>/inject.py`)

| CLI (version) | Event | Result | Switched on |
|---|---|---|---|
| Claude 2.1.352 | `PostToolUse`, JSON `hookSpecificOutput.additionalContext` | reaches the model after the tool result; a bare word does not | yes (JSON) |
| Claude 2.1.352 | `UserPromptSubmit`, bare stdout | reaches the model beside the prompt | yes |
| Codex 0.178.0 (`codex exec`, scratch `CODEX_HOME`) | `PostToolUse` JSON; `UserPromptSubmit` bare | same as Claude; bare `PostToolUse` fails | yes |
| Copilot 1.0.128 (BYOK vs `stub_openai.py`) | `postToolUse`, `userPromptSubmitted`, flat `{"additionalContext":…}` | reaches the model; a bare word does not, on either | yes |
| Antigravity | not run (needs a read-only copy of `agy`: copying an installed binary is forbidden) | `antigravity/inject.py` written, never run | no (idle delivery only) |
| OpenCode 2.6.1 | not probed (the plugin API has no known way to add model context) | none written | no |
| Muse | not probed (a bare run tried to write into the install; `--provider echo` shows no request) | none | no |

Rows and run commands: `docs/third_party_update_checklist.md` section 1.7.

### What was built

- Hooks (step 8): the shared Claude/Codex session hook (sh + PowerShell twins,
  same bytes out) and Copilot's `turn.sh`/`turn.ps1` print only
  `tabs_mcp::NOTICE` (fixed sentence, no label/count/path/text), beside the
  next prompt and after the next finished tool, and remove the marker they saw.
  A subagent's tool call (header carries `"agent_id"`) leaves the marker for the
  tab's agent. `/clear`, `/new`, `/resume` prompts get none. An inbox read
  clears both marker copies; a spent hint never blocks a wake (tested).
- Marker: `agent_turn::note_mail` rewrites at most once a minute per tab.
- Phone (step 9): `GET /api/v1/projects/{id}/board` in `host/board.rs`, shape
  `protocol::MobileBoard`; `tabs_mcp::snapshot_in` reads
  `tab_messages.json` read-only (never the window's memory, nothing written or
  pruned; expired rows left out). `SavedTab.id` / `ResolvedTab.saved_id` map
  saved tab ids to public tab ids (never sent). Drawer entry **Board** opens
  `BoardSheet` (`mobile-web/src/screens/BoardSheet.tsx`).

### Deviations from the plan, with reasons

- The Codex probe ran `codex exec`, not the TUI (the TUI needs a login). The
  hook events are the same in both.
- The once-a-minute throttle lives in `note_mail`, not in the hook (a hook
  cannot count): a message inside the gap leaves no hint. The wake and the
  inbox still work; the next prompt after the gap, or an idle wake, delivers.
- The phone has no round counter or Stop: both exist only in the window's
  memory and the sidecar must not read it. The sheet says so.
- Phone claims are not filtered by live membership (window memory); they are
  filtered to tabs the phone sees, and by the 4 h life.
- The plan's `mobile-dist/` bundle is gitignored: `npm run mobile:bundle` leaves
  nothing to commit; the dev build bakes it.
- With no `settings.json` the Board says "off" (`tabs_mcp::enabled_in` reads an
  unreadable file as off, as the lane itself does).

### Gotchas

- Vibe shares the hook script but is not hint-enabled (no probe).
- `stub_openai` and `stub_anthropic` request logs now carry `marks`.
- Never run `muse` or `agy` in place for a probe: they write into the user's
  install dir.
- The phone host test fixtures need a saved tab `id` in `terminals.json` for a
  message to map to a public tab id; a tab without one is null on the phone.
- A host event crosses as its name, the tab as a public id, masked paths and a
  status word only; add a field to `board::event_view` deliberately.

### Gate status

`scripts/gates-job.sh` on the full tree before commit 2 and before commits 3/4:
all green (brand, whitespace, lint-fe, build, vitest, clippy x3, `cargo test`,
`test-dlib`). Library tests 7368 passed (23 ignored); vitest 1108 affected files
passed. New tests: `a_snapshot_reads_the_file_alone_and_changes_nothing`,
`the_board_route_reads_the_mailbox_file_masks_it_and_leaks_nothing` (+ the
route added to the scoped-routes test), `a_spent_hint_never_blocks_a_wake_and_an_inbox_read_clears_the_marker`,
`the_mail_marker_is_left_at_most_once_a_minute_per_tab`,
`mail_notice_rides_the_next_prompt_or_tool_once_and_spends_the_marker`,
`the_turn_hook_prints_the_fixed_mail_notice_once_and_spends_the_marker`,
`MobileBoardSheet.test.tsx` (2) and a Board row in `MobileProjectFiles.test.tsx`.
Commit 4's gate run covered the tree before a one-line fixture swap in the
board test (a fake key the privacy check refused became `hunter2`); that test
was rerun alone.

### For the merge

- `src/lib/i18n/{en,de,es,fr,it}.ts`: one block of 23 `mobile.board.*` keys
  right after `mobile.gitSheet.missing` in each.
- `src/lib/untested.ts`: one row `mobile.project.board`, after the last
  `mobile.*` row.
- `docs/filemap_backend.md`: two rows (`host/board.rs`, `tabs_mcp/snapshot.rs`);
  `docs/filemap_frontend.md`: one row (`BoardSheet.tsx`).
- No `command_class.rs` or `commandClasses.ts` change (no Tauri command).
- Also: `docs/help/mobile.md` (section "The Board on the phone"),
  `docs/help/agent-clis.md`, `docs/context/tab_messaging_mcp.md`,
  `src-tauri/src/services/mobile_control/{protocol,discovery,headless,host}.rs`.
  I did not touch `src/components/cockpit/`, `src/stores/tabMessages.ts` or
  `src/lib/window/tabsMcp.ts`.

### Flagged for user

- Antigravity's hook delivery is unprobed: a person with the install runs
  `python3 -I scripts/verify-cli/antigravity/inject.py <label> <read-only copy
  of agy> <port>` (with `AGY_CLI_DISABLE_AUTO_UPDATE=1`), and on a pass the
  Antigravity hook branch can be switched on. OpenCode (plugin API research) and
  Muse (a signed-in run) are unprobed; both keep idle delivery only.
- Nothing ran live. Mid-turn check: Messages on for a project, two Claude tabs;
  make tab A run a long tool-using turn, send it a message from tab B, and see
  the fixed notice appear after A's next tool (and beside its next prompt when
  idle); then `tabs_inbox` in A and confirm no second notice.
- Phone Board check: in the phone app open a project, drawer (☰), **Board**:
  the timeline shows the messages, claims above it, tap Refresh after a new
  message; with the desktop closed it still reads; switch tab messages off in
  Manage CLIs and it says so. Run `npm run backend:stale`; the phone route is
  backend, so the running window needs the new build.
