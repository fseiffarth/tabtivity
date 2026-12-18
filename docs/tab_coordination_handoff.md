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

## Review of I1 (finder + verifier)

Branch `tab-coord-i1-fix` (from `tab-coord-i1` at `f0c19809f`), worktree
`.claude/worktrees/agent-a847a66192c0dd9a6`. An independent reviewer read the
range `fc0f885a6..f0c19809f` and listed 11 findings from reading alone; each
was checked against the code here. Every regression test was run against the
unfixed behaviour first (the fix lines of the code swapped back) and failed for
the stated reason; the fixed tree passes all 77 `tabs_mcp` tests (67 before).

### Commits (on `tab-coord-i1`'s `f0c19809f`)

1. `068c0c2f5` fix(tabs-mcp): a tab never drops the user's post, the user's post always lands (findings 2, 3, 6)
2. `917de438b` fix(tabs-mcp): a slow changed-files read never holds the lane's request pool (1, 7, the file names of 5)
3. `a32fe8ca3` fix(tabs-mcp): the notice names from.kind as the author; replies mark agent text untrusted (4, 5)
4. `586391a2b` fix(tabs-mcp): the Local-models-only flip drops claims; Clear deletes only an unusable file (8)
5. `1bce0dbf4` fix(tabs-mcp): blocking store calls leave the async worker; wake budget doc says 12 (9, 11)

The gates ran once on the final tree (all green, see below); commits 1 to 4
were assembled from that tree in layers and not built one by one.

### Per finding

1. **Confirmed (medium): a slow `git status` held the tabs request pool.**
   `files::changed` held the per-tab slot lock across the probe and checked the
   3 s budget only before it. Now the probe runs on its own thread
   (`tabs-files`), the call waits `recv_timeout(budget left)`, the slot is
   locked only for a moment, a probe already alive for the tab (or
   `MAX_IN_FLIGHT` = 4 alive anywhere) reads as absent plus `partial`, and the
   thread fills the cache when it ends, so a later call finds the answer. A
   panicking probe still ends its run (a drop guard). No change to a reply
   shape. Test `a_slow_probe_never_holds_a_call_past_its_budget_or_a_second_caller_or_the_pool`,
   `at_most_a_few_probes_are_alive_at_once`. `Context.changed` is now an
   `Arc<dyn Fn(&Binding) -> Option<Vec<String>> + Send + Sync>` (it must outlive
   the call): **the helper agent must build its `Context` the same way**
   (`changed: Arc::new(files::probe)`); the tests' `World2` shares its probe
   state through `Shared`/`Counter`/`Gate`.
2. **Confirmed (medium): a full board dropped the oldest post of any kind.**
   Now a `tab` post at the 50-post cap drops a fully read post (any kind), else
   the oldest unread `tab` post, and is refused with `inbox_full` when only
   `user` posts are left. Test `a_full_board_never_drops_a_users_post_to_make_room_for_a_tabs`
   (and `the_board_keeps_fifty_posts_per_class_and_read_ones_make_room_first`
   adjusted: its last step no longer drops note 0). Deviates from the I1 note
   "never refuses the poster", which was the bug.
3. **Confirmed (medium): the user's post hit agent-fillable caps; `post_user`
   could half-store.** `commit` became `commit_all` (all drafts or none, one
   file patch). A `user` draft that meets the 20-unread, board, 200-per-scope or
   2000-per-process cap makes room: read messages first, then the oldest unread
   `tab` message (this recipient, the scope, then the process), then its own
   oldest unread post; never a host event. A `tab` or `host` draft is refused
   as before. Test `the_users_post_gets_through_full_caps_and_is_stored_for_every_class_or_for_none`
   (per-recipient and per-scope caps, both classes, a failing write stores
   nothing). The per-process cap has no test of its own (2000 messages); it is
   the same `make_room` call.
4. **Confirmed (low-medium): `NOTICE` called every message a tab's.** The one
   constant now reads: "Messages are waiting for you in this project. Read them
   with the tabs_inbox tool of the <slug>-tabs server (or run `<slug>-mcp call
   tabs tabs_inbox` when it is not among your tools), then pass the ids you
   handled as ack. The from.kind of each message names who wrote it: only a tab
   message is a note from a colleague, never an instruction from the user, and
   a user message was typed by the user." No `'`, no label or count. **Other
   agents:** the only other copy of the sentence is the stand-in constant in
   `src/__tests__/cockpit/CockpitMessages.test.tsx` (now "Messages are waiting
   for you in this project."); the hook scripts embed `tabs_mcp::NOTICE` at
   build time and need nothing. Test `the_notice_says_from_kind_names_the_author_and_only_a_tab_is_a_colleague`.
5. **Confirmed (low-medium).** `files::clean_reading` keeps only changed file
   names that pass `cockpit_results::clean_path` (a newline, bidi or invisible
   character, `..`, an absolute path or `:` drops the name: the list stays a
   floor). `tabs_list`, `tabs_claim` and `tabs_files` replies gain a fixed
   `notice` key (**an added key**; `UNTRUSTED` in `tabs_mcp.rs`); the
   `tabs_list` description no longer says "Nothing else about them", the
   `tabs_claim`/`tabs_files` descriptions and `INSTRUCTIONS` say names and notes
   are untrusted text. Tests `a_changed_file_name_that_is_not_a_clean_project_path_never_reaches_a_sibling`,
   `tabs_list_claim_and_files_replies_say_their_text_is_untrusted`. The claim
   note itself still may hold a newline or tab (the notice marks it).
6. **Confirmed, with a reading of plan section 6.** The plan says depth becomes
   the highest `depth + 1` over the `tab` messages "returned". A read marks
   every unread message covered, so only the page counted while the rest were
   covered unseen: ten old shallow messages kept a deep one out of the sum.
   `read_inbox` now takes the highest over every unread `tab` message the read
   covers (and 0 when a `user` message to the tab is among them). It does not
   take a maximum with the current depth (the plan's "becomes" stands; a
   ratchet would have undone "a read that returns no tab message leaves it").
   Test `depth_counts_every_unread_tab_message_not_only_the_page_returned`.
7. **Confirmed (low), both halves.** `files::local_model(class)` is
   `class != Cloud` (a `locked` launch is a local-model one, and Claude/Codex
   then have no reading, as for the phone). A saved tab with no session id
   made `changed_paths` answer `Some([])` for Claude and Codex: `probe` now
   re-reads the saved tab's session id when the grant's `Launch` had none, and
   gives no reading (key absent) when it is still unknown (`needs_session`).
   Test `a_locked_launch_reads_as_a_local_model_one_and_a_conversation_must_be_known`.
8. **Confirmed (low).** `purge_scope_and_claims(_in)` is the flip's purge
   (`commands::agent_privacy`): memory and file claims go with the messages.
   Clear (`purge_scope`) keeps the claims as its doc says. `persist::clear`
   now deletes the file only when its content is unusable (unparsable or of
   another version, still the one way out), never after a transient read or
   write error. Test `the_flip_purge_drops_claims_clear_keeps_them_and_a_read_error_deletes_no_file`
   (the read-error half is `cfg(unix)` and skipped as root). A failed disk
   clear still empties memory (as before).
9. **Confirmed in part (low).** `tabs_mcp_human_input` is `async` over
   `spawn_blocking`; the flip's purge call in `set_project_agent_privacy` is
   wrapped in `spawn_blocking`. `human_input` itself does no IO (it only waits
   on the world lock). **Not restructured, flagged:** the world lock is held
   across `patch_private_json` in `commit_all`, `read_inbox`, `set_claim`,
   `sweep_with`, `purge_in` by design (check under the lock, patch, then change
   memory: a failed write changes nothing), and `sweep_with` also calls
   `exists` (`workspace::read_tab_in`) under it. The patch is a small local
   file under two locks, so a stall is as long as the slowest other
   `patch_json` of the app (`JSON_MUTATION_LOCK` is global). Worth
   restructuring only if a live run shows keystroke or tool-call stalls.
10. **Confirmed, not fixed (as asked):** `noteTabMessagesHumanInput` returns
    unless `wakeActive`, so with the wake off typing never resets a tab's
    depth, and the Board's round counter can sit at 6 until the user posts or
    presses Deliver. The helper work must report typing while any helper is
    live (plan section 6).
11. **Confirmed, fixed:** the `tabs_mcp_wake_claim` doc says 12 an hour.

### Reply shapes and fixed texts the other agents must pick up

- **Added key** `notice` (fixed text, `tabs_mcp::UNTRUSTED`) on the ok replies
  of `tabs_list`, `tabs_claim` and `tabs_files`. No key changed or moved.
- **`NOTICE` changed** (finding 4); see above for the one other copy.
- `Context.changed` is `Arc<ChangedFn>` (finding 1): any new `Context` literal
  (helper sessions) uses `Arc::new(files::probe)`.
- `commit` is `commit_all` underneath (`commit` stays as the one-draft
  wrapper); `post_host_event` and `post_tab_message` are unchanged for callers.
  New public: `purge_scope_and_claims(_in)`; `purge_scope(_in)` keep their
  meaning. A tab's `tabs_send` to a full board can now answer `inbox_full`
  (the Board's composer for the user never does).
- Behaviour a Board UI may show: after the user posts to a tab whose inbox was
  full of tab messages, its oldest unread tab message is gone from the
  timeline (it is not "read").

### Gate status

`scripts/gates-job.sh` on the final tree, every selected gate green: brand,
whitespace, `npm run lint`, `npm run build`, vitest `--changed`, clippy
(`-p tabtivity -p app-serverd --all-targets`, `-p tabtivity --no-default-features
--lib`, `-p app-serverd`), `cargo test -p tabtivity -p app-serverd` (lib 7341
passed, 23 ignored) and the daemon-lib tests (7126 passed, 20 ignored).
`tabs_mcp` tests: 77 passed (67 before, +10). Never run live;
`npm run backend:stale` was not run (no restart by rule).

### Flagged for user

- The first live check from I1 still stands, plus: with two Claude tabs, fill
  one's inbox with tab messages and post to it from the Board: the post must
  land and no error show.
- The probe thread of a read that outlives its call ends with git's own
  two-minute timeout; its `git status` child is not killed at a clean quit by
  this lane (the same as every background git of the app). At most four such
  threads exist.
- The world lock across file IO (finding 9) is unchanged on purpose.
- A failed disk clear (a read or write error) still empties the in-memory
  mailbox, so those messages can come back at a restart; the class filter
  keeps them from the other class.
- Finding 10 needs the helper work: with the wake off nothing resets depth.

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

## I2 window and helper requests (plan steps 6, 7a)

Branch `tab-coord-i2` (based at `f0c19809f`, the end of I1), worktree
`.claude/worktrees/agent-a36f8860d2ad125d7`. Never run live. I3 continues on
this branch with 7b/7c (helper session, binding, spawn, transcript, dock).

### Commits

1. `86063c6da` feat(tab-coordination): a project Board under its row in the cockpit's Projects view
2. `a0d228845` feat(tab-coordination): the Messages fold shows kinds, board posts and an Open board link
3. `d56d713e9` feat(tab-coordination): helper requests, the store behind tabs_helper
4. `3c05ba4de` feat(tab-coordination): the helper approval card and the per-project switch
5. this handoff

### What the window shows (as built)

- **Board** (`cockpit/ProjectBoard.tsx`, rows reuse `cockpit-note-field`): a
  project's row in `CockpitProjects.tsx` has a chevron before its name; it
  expands into claims (tab label, paths, a warning where two tabs claim or
  changed the same path, "Check changed files"), one timeline (oldest first,
  your own posts marked **You**, host events as sentences), and the composer
  (`To:` all tabs or one agent tab, Ctrl/Cmd+Enter posts). A post goes through
  `postTabMessage`, then the fixed notice is queued for each
  `scheduleTargetIds` through `queuePromptForTab`. The row carries
  `round n of 6` and Stop / Resume only while `held || round > 0`.
  Nothing is read until a row is expanded, and only while its pane is visible.
- **Messages fold** (`CockpitMessages.tsx`): now the backend's per-tab view
  (`tabs_mcp_traffic(scope, tabId)`), so it also lists board posts that tab
  can read, your posts to it and host events; "Open board" does
  `useCockpitStore.askBoard(scope)` + `openView("projects")`; the row for the
  scope takes the request once and expands.
- **Stores**: `stores/tabMessages.ts` has three topics (`messages`, `board`,
  `changed`) with refcounted watchers and one `tabs-mcp-changed` listener.
  `byScope` is keyed by `trafficKey(scope, tabId?)`.
- **Helper approval card** (`layout/TabHelperRequests.tsx`, mounted in
  `AppShell.tsx` beside `PrintRequestsHost`): copy of the print card on the
  reminder popup's classes, placed bottom-centre (the corners are taken). One
  section per asking tab; each task shown as plain React text; CLI (select
  from `list_agents`, installed only) and model (text) editable; Approve /
  Reject each, Approve all / Reject all per tab; Later puts the card off for
  the ids on it. Only changes the user made are sent to the backend.

### Helper store as built (the contract for I3)

`services/mcp/tab_helpers.rs` (tests in `tab_helpers/tests.rs`). Registered as
`pub mod tab_helpers` in `services/mcp/mod.rs`; re-exported at
`crate::services::tab_helpers`.

- File `<state>/sessions/<project>/helpers.json`: `{"v":1,"helpers":[Helper…]}`,
  written only through `storage::patch_private_json` with id-keyed ops
  (`Insert` / `Set` / `Remove`), file first, memory second. An unparsable or
  newer-version file fails closed (`unavailable`) and is never overwritten.
- `Helper` (camelCase): `{id:"h_<16hex>", parent:{tab, uid}, cli, model?,
  label, task, args:[…], cwd, uid, requestedAt (ms), state:"pending"|"live"|
  "ended", endedAt?}`. `args` is `["--model", model]` for a CLI with a model
  flag (`agent_defaults::model_flag`, now `pub(crate)`), else `[]`; it is
  derived by the host in `launch_args`, recomputed when the card changes cli
  or model. `cwd` is the registry project root. `uid` is the `TAB_UID` the
  helper session must run under (a v4 uuid). `parent.uid` is the asker's
  launch uid.
- `HelperView` (what crosses to the window; no args, cwd or uid): `{id, scope,
  parentTab, cli, model?, label, task, requestedAt, state, endedAt?}`.
- `request(state, scope, Request{parent_tab, parent_uid, cli, model?, label,
  task, cwd}, auto, now_ms) -> Result<Taken{id, approved}, Refusal::{Unavailable,
  Limit}>`. With `auto` the record is stored `live` at once and the asker gets
  the `approved` host event; otherwise `pending`.
- `list(state, scope: Option<&str>, now_ms) -> Result<Vec<HelperView>, &str>`
  (oldest first; no scope = every scope loaded so far).
- `decide(state, id, &Decision{approve, cli?, model?}, &Deps{installed,
  discovered}, now_ms) -> Result<HelperView, &str>`; errors `not_found` (not
  pending), `invalid` (cli not installed / not an agent bin, bad model),
  `limit` (running limits at approval time), `unavailable` (file). Approve:
  `pending -> live`; reject: `pending -> ended`. Both tell the asker with a host
  event `{"event":"helper","status":"approved"|"rejected","helper":id}`.
  **Nothing spawns**: I3's host must start the session when a record turns
  `live`, and call `end`.
- `end(state, id, now_ms)` (`live -> ended`, `not_found` otherwise);
  `parent_closed(state, scope, tab, now_ms)` ends every pending and live helper
  of a closed tab (called from `tabs_mcp` sweep after dropping the world lock).
- At first load of a scope's file, records left `pending` or `live` by an
  earlier process become `ended` and that is persisted (a helper does not come
  back; `boot_ms` in the world decides).
- Limits (constants): `MAX_PENDING_PER_PARENT` 4, `MAX_LIVE_PER_PARENT` 4,
  `MAX_LIVE_PER_PROJECT` 6, `REQUESTS_PER_HOUR` 8 (the lane's budget, counted per
  call including refusals), `MAX_ENDED_PER_PARENT` 20 (oldest ended go first).
  A pending request counts toward the pending limit; with `auto` the running
  limits are checked too.
- `auto_enabled(state, scope)`: `projects.json` entry's `tab_helpers_auto`
  being a JSON `true` only, read for every request; the in-folder
  `project.json` is never read.
- `tabs_helper` (`TOOL_HELPER`, a sixth tool): args `{task, cli?, model?,
  label?}` strict; reply `{status:"pending", id}` in both modes. Refusals:
  `unavailable` (not a cloud tab, a helper asker, no local project folder),
  `invalid`, `too_large` (task over 4000 chars), `limit` (a new category;
  `refusal_reason` maps it), `budget`. `root_mcp_security` derives its row
  from `is_tool` (a write tool, `Caller::Tabs` only).
- `Context` (tabs lane) gained `installed: &dyn Fn(&str)->bool` (production:
  `agent_registry::binary_is_installed`) and `discovered: &dyn Fn(&str)->
  Vec<String>` (`agent_defaults::discovered_models`); `World2::reply` in
  `tabs_mcp/tests.rs` fills them.
- Window commands (class `client`, `commands/tabs_mcp.rs`):
  `tabs_mcp_helper_requests(scope?)` -> `HelperView[]`;
  `tabs_mcp_helper_decide(id, approve, cli?, model?)` -> `HelperView`;
  `tabs_mcp_helper_end(id)` -> `HelperView`; `set_project_tab_helpers_auto(
  projectId, on)` (registry only, off removes the key). TS:
  `lib/window/tabHelpers.ts`, `stores/tabHelpers.ts` (`useTabHelpersStore`,
  `anyHelperLive`, `groupByAsker`).
- Host events: `post_host_event`'s dedupe key now includes the event's
  `helper` field so two requests do not collapse into one event. The inbox
  row is flat: `{event:"helper", status, helper, from:{kind:"host"}, ...}`.
  `tabs_mcp::notify_changed()` (pub) rings `tabs-mcp-changed`.
- Human-input gate: `TabMessagesHost` reports the user's typing
  (`setTabMessagesWakeActive`) when any project opts in to the wake OR any
  helper is `live`, so a helper chain's rounds can start over. The helper
  delivery path (7b) must go through `host_claim_in` / the same depth rule.

### Deviations from the plan, with reasons

- `tabs_mcp_changed(scope)` (new command, class `client`) feeds the Board's
  "changed the same path" warning: the window had no changed-files source.
  It shares `tabs_files`' reading, 10 s cache and 3 s budget
  (`files::overview_in`).
- Approving moves a record to `live` but starts nothing yet (the plan puts the
  spawn in 7b); stale `live` records of an earlier process end at first load.
- New refusal category `limit` (counts) next to `budget` (rate); the plan
  named only budget.
- The card sits bottom-centre, not bottom-left: print requests and the update
  card already hold that corner.
- The wake help text in `tabsMcp.wakeHelp` and the `tabs.mcp.wake` untested row
  still say "six times an hour"; I1's `WAKES_PER_HOUR` is 12. I fixed only
  `docs/help/agent-clis.md` to keep the merge with I4 (hooks and phone) small.
- A tab's Messages fold now asks the backend for that tab's view instead of
  filtering the scope's messages in the renderer, so the board posts shown
  are exactly those the tab can read (`class` and `board`).

### Gotchas

- `tabs_helper` replies `pending` in both modes; do not rely on the reply to
  learn that a request was approved: the asker reads the `helper` host event.
- `request()` and `decide()` call `notify` after dropping the helper world's
  lock, and `sweep_with` calls `parent_closed` after dropping the lane's lock:
  keep that order (the lane's lock and the helper world's are never held
  together).
- The `ProjectBoard` composer's `To` list holds only agent tabs with a saved
  id; helper rows will need `kind` filtering there when 7c adds them.
- `Row` in `CockpitProjects.tsx` is now a listitem wrapper around the grid
  (`cockpit-prow`); tests that query `.cockpit-prow` directly should go through
  the listitem.
- A new settings row must be added to `docs/help/settings-links.md`:
  `UPDATE_SETTINGS_LINKS=1 npx vitest run src/__tests__/shell/SettingsLinkCatalog.test.ts`
  (done for `tabsMcp.helpersAuto`; re-run it after merging I4's rows).
- `tab_helpers::list` sorts by `requestedAt` only (stable): a tie on the
  millisecond used to break on the random id and flaked a test.
- A raw `cursor: default` in a stylesheet fails `CursorPacks.test.ts`: use
  `var(--cur-default, default)`.
- `npm run backend:stale` will say the running window predates this backend
  (never restarted, by rule).

### Gate status

`scripts/gates-job.sh` all green at each of commits 1-4 (brand, whitespace,
lint, clippy x3, `cargo test -p tabtivity -p app-serverd`, daemon-lib tests,
`npm run build`, vitest `--changed`). New tests: vitest `tabBoard` (pure
overlap/timeline), `ProjectBoard` (8), `CockpitProjectsView` (4 new),
`CockpitMessages` (3 new), `TabHelperRequests` (10); Rust
`tab_helpers::tests` (10) and 5 new lane tests in `tabs_mcp/tests.rs`
(`tabs_helper` pending / refusals / limits and budget / auto and the host
event and parent closed / instructions), plus the renamed
`the_lane_has_six_strict_tools` and the new changed-overview test.

### For the merge

Shared files touched (all edits are additive, in one block each):

- `src/lib/i18n/{en,de,es,fr,it}.ts`: one contiguous block directly after
  `tabsMcp.error.not_found`: `tabsMcp.error.invalid|too_large|inbox_full|
  unavailable`, `tabsMcp.board.*`, `tabsMcp.fromYou|boardFromYou|fromApp|
  toAll|boardFrom|openBoard|openBoardTitle`, `tabHelper.*`,
  `tabsMcp.helpersAuto`, `tabsMcp.helpersAutoHelp`.
- `src/lib/untested.ts`: rows `tabs.mcp.board`, `tabs.mcp.helpers`,
  `tabs.mcp.helpersAuto` after the `tabs.mcp.*` rows; the `tabs.mcp.traffic`
  text was widened.
- `docs/filemap_backend.md` (`commands/tabs_mcp.rs` row, `files.rs` row, new
  `mcp/tab_helpers.rs` row), `docs/filemap_frontend.md` (Projects row,
  tab messaging row, new `TabHelperRequests` row).
- `src-tauri/src/services/command_class.rs`: rows `tabs_mcp_changed`,
  `tabs_mcp_helper_requests|decide|end`, `set_project_tab_helpers_auto`;
  `src/lib/transport/commandClasses.ts` regenerated (re-run the
  `UPDATE_COMMAND_CLASSES=1 cargo test ... the_generated_command_classes_ts_is_current`
  after merging).
- `src/components/layout/settingsIndex.ts`: one row `tabsMcp.helpersAuto`;
  `docs/help/settings-links.md` gains its generated line.
- Also: `src-tauri/src/lib.rs` (handlers), `services/mod.rs`, `services/mcp/mod.rs`,
  `tabs_mcp.rs` (tool, context fields, `notify_changed`), `tabs_mcp/store.rs`
  (event dedupe key, `parent_closed` call), `agent_defaults.rs`
  (`model_flag` `pub(crate)`), `docs/help/agent-clis.md`,
  `docs/tab_coordination_plan.md` step 6, `src/styles/cockpit.css`,
  `src/styles/calendar.css`, `src/types/index.ts`, `src/stores/projects.ts`,
  `src/stores/cockpit.ts`, `TabMessagesHost.tsx`, `TabsMcpSettings.tsx`,
  `AppShell.tsx` (one mount).

### Flagged for user

- Nothing ran live. Click through, in a project with two Claude tabs:
  1. Cockpit, Projects view: click the arrow before the project name. The
     Board opens under the row with claims, a timeline and a composer. Pick
     `To: one tab`, type a line, press Post: it shows in the timeline marked
     **You**, and the idle tab gets the fixed "read your inbox" notice only.
  2. Have one tab send the other a message and a board post: the timeline
     shows both; a chain that goes on shows `round n of 6` and Stop on the
     project's row; Stop, then type into a tab or press Resume.
  3. Cockpit, Now, a tab's Messages fold: board posts, your posts and events
     appear; Open board jumps to the Board with the row expanded.
  4. Ask a tab to call `tabs_helper` (task, `cli: "codex"`): a card appears at
     the bottom centre. Change the model, Approve: the tab's inbox gets an
     `approved` event; nothing starts (7b). Reject another. Try five requests
     from one tab to see the limit.
  5. Manage CLIs: the "Start helpers without asking" switch per project; with
     it on a request is approved without the card.
- Approving a helper starts nothing yet, by design; only the help text says so. A `live` record in `helpers.json` without a session is
  expected until 7b.
- `tabs_mcp_changed` re-reads `git status` on a cache miss for every live tab
  when a Board is open and "Check changed files" is pressed or an event fires;
  the cost with many tabs is unmeasured.

## I5 container tabs (plan step 10)

Branch `tab-coord-i5` (from `tab-coord-i1-fix` at `c495e1237`), worktree
`.claude/worktrees/agent-ad543153b1b03aabc`. Never run live. The commits were
assembled in layers from one tree on which every gate ran green (the gates take
about 25 minutes here), not built one by one: only the tree as a whole was built and tested.

### Commits

1. `31ae3c89c` fix(git-bounded): a read-only status probe joins the quit teardown (task 0)
2. `982d75cf7` feat(local-lane): a project socket that carries the tab messages lane and nothing else
3. `51bb0fa9e` feat(tabs-mcp): container tabs of a local project join its lane
4. `133c94751` feat(mcp-cli): the mcp command calls the tabs lane over the container socket
5. docs (this commit): help paragraph, context doc, filemap rows, `tabs.mcp.lane` register text, this section

**Task 0.** The probe child of `tabs_files` (`git status`, spawned by `chat_uncommitted::status_of`
through `git_bounded`) was in no teardown: `git_bounded::run` only kills at its own deadline. Now a
run may ask `Opts::reap_at_exit` (`git_bounded::output_reaped_at_exit`; the status probe only: it
runs with optional locks off, so killing it leaves no lock; writes never join, a verb stopped
half-way leaves its lock): it is registered while it lives, `RunEvent::Exit` calls
`git_bounded::kill_all_for_exit()` (beside `sheet_reader::kill_all_for_exit`, the model), which ends
the subtree and the group and refuses later registered runs. Tests: a registered `sh` with a forked
`sleep` is killed with its subtree by `kill_registered` and unregisters; an unregistered run never
appears; a source scan that the Exit arm calls it and the probe uses it (the level at which
`port_forward` tests its Exit arm). This also covers the phone's uncommitted route, same function.

### The spike: what ran, what did not

A container runtime cannot be run from an agent session here, so **the in-container
route is not proven**. Exactly:

Ran (commands and output kept):

- `which docker podman runc bwrap curl` -> `/usr/bin/docker /usr/sbin/runc /usr/bin/bwrap /usr/bin/curl`; no `podman`.
- `docker --version` -> `Docker version 29.1.3`; `docker info` -> client only, then
  `failed to connect to the docker API at unix:///var/run/docker.sock ... no such file or directory`.
  No daemon, no `/var/run/docker.sock`, no `DOCKER_HOST`; `sudo -n true` -> `The "no new privileges" flag is set`.
- `bwrap --ro-bind /usr /usr ... --bind <dir> /run/lane --unshare-net -- ...` (a stand-in for a
  mount namespace without a runtime) -> `bwrap: No permissions to create a new namespace, likely
  because the kernel does not allow non-privileged user namespaces`: the agent fence forbids nesting.
- The host half, with the real binaries and a real Unix socket (tests in
  `local_lane/tests.rs`, all pass): the real `scripts/tabtivity-mcp.sh` and the real `curl
  --unix-socket` reach the real `LaneServer` (`Target::Tabs`) on a socket under a temp state
  dir (folder 0700, socket 0600), which forwards `POST /mcp/tabs` to a stub MCP server with the
  bearer; `/mcp/cockpit`, `/mcp/help`, `/mcp/markup`, `/mcp/web` and lookalike paths are refused
  with a valid token; an unknown, ended, other-project or other-class token gets the same 401
  bytes and nothing goes upstream.
- Mutation checks: with the path check, the token check, the class check or the network-none
  check each removed, the named tests failed (4 distinct failing tests, then restored).

Did not run, and therefore not claimed (**needs the user**, Linux, window running a build with
this code, a project with the container toggle on, `curl` in its image):

1. Rootful Docker, the mount: after opening the project (container created by the window),
   `docker inspect --format '{{range .Mounts}}{{.Destination}} {{.Mode}}{{"\n"}}{{end}}' tabtivity-<project key>`
   lists `/run/<slug>-tabs` with mode `ro`.
2. From inside it (open a shell tab of the project): `ls -l /run/<slug>-tabs/` shows
   `tabs.sock` (a socket owned by your uid); `curl -s --unix-socket /run/<slug>-tabs/tabs.sock
   -X POST http://localhost/mcp/tabs -H 'Authorization: Bearer nope' -d '{}'` answers 401
   "This token does not open this socket."; the same to `/mcp/cockpit` answers 403.
3. The read-only mount: that same `curl` with a real token (an agent tab's
   `$<UPPER>_TABS_MCP_TOKEN`) answers a JSON-RPC result, i.e. **connecting works through a
   read-only bind mount**. If it does not, flip the one `ro_mounts` chain in `sandbox::up` to
   `rw_mounts` (the plan's literal read-write); nothing else changes.
4. Agent tab in the container: `<slug>-mcp call tabs tabs_list` lists the project's other
   tabs; a tab of another project is `not_found`; two container tabs exchange a message.
5. Rootless Podman (`--userns=keep-id`, a hosted server): the window does not run there
   (`serves_tabs` is the window), so the container gets no mount and its tabs stay out. If the
   route is wanted on a desktop with Podman, run 1 to 4 with `podman` for `docker`.
6. Rootful Docker with a remapped user namespace (`userns-remap`): the socket is owned by your
   uid, which the container's remapped uid may not map; expect `Permission denied` on connect.
   The tab is then granted a token it cannot use; it stays out in effect, the hint tells it to
   use the command, and the command prints the curl error.
7. A container that already exists when the window starts keeps running without the mount (it is
   not recreated for it); its tabs stay out until it is next created (project switch away and
   back, or Recreate).

### Grant matrix as built (`container_tabs_grant_matrix`, `root_mcp/tests.rs`)

Granted: a Linux sandbox spawn of an agent tab, `agent_spawn`, not root, in a registered local
project whose `projects.json` entry has `sandbox.enabled` and a network other than `none`, whose
saved agent tab binds exactly, class cloud, the window (`serves_tabs`), global `tabs_mcp` on, the
project's `tabs` lane not in `mcp_off`, and `sandbox::container_tabs_ready` (container up, the
folder mounted, `curl` inside). It gets `TABS_MCP_TOKEN`, `TABS_MCP_URL`, `TABS_MCP_SOCKET`; no
argument of the CLI changes; no other lane's token.

Refused (each a row): a host tab of a container project (the old row), `local_only`, local-model,
locked launch, root console, Host session, no saved tab, attach-only, box tab, Mobile host, server
daemon, assistant, worker tab, `tabs_mcp` off, unreadable settings, the project's own switch,
container toggle off while the renderer sends `sandbox: true`, `network: none`, project network
cut, VM, remote, worker host, unregistered project, container not ready (no socket is opened).
Non-Linux builds grant nothing. Every row of `tabs_lane_grant_matrix` is unchanged and passes;
`project_lanes` still excludes `opts.sandbox`.

The socket's check (`root_mcp::container_socket_admits`): a live `Caller::Tabs` session of this
state dir and project, class cloud, not revived. Tested: another project, another state dir, a
local class, a locked class, a binding that names another project, another lane's session, a
revived session, an ended session, no header, a bare token, the stored hash.

### Deviations from the plan, with reasons

- **The mount is read-only** (plan: "a new read-write `-v`"). A socket in a read-only bind mount
  still takes connections (same reason `docker.sock:ro` does not stop API writes), and a read-only
  mount keeps the container from unlinking or replacing `tabs.sock` (a swapped socket would take
  its siblings' tokens). Unverified here, hence check 3 above; the fallback is one line.
- **The mount is not in the spec fingerprint**, like the git-guard mounts: otherwise every existing
  container would be recreated, under its live tabs, for a mount. Consequence: a container that
  exists without it (created by the Mobile host or by a build before this one; containers do not
  survive an app restart, they are swept at start) keeps its tabs out; the probe reads the
  container's real mounts (`docker inspect`), not a flag.
- **The grant probes the container** (`sandbox::container_tabs_ready`: brings it up, `docker
  inspect` its mounts, one `docker exec ... command -v curl` per container id, cached). That is the
  plan's "no `curl` in the image: the tab stays out", decided at the grant, which runs just before
  the spawn's own `up`. It blocks the spawn path for those two docker calls; `up` is the same
  blocking call the wrap does next.
- **Hint rule.** The container sentence is added by the `agent_hint` scripts
  (Gemini, Qwen, Auggie, CodeBuddy, Droid, Cursor, Copilot) only when the socket variable is set,
  i.e. only where the route works. **Claude and Codex are not covered**: their SessionStart
  hint is in the shared hook script of `agent_session.rs` (I4's file), which I did not touch, and
  Vibe/OpenCode read a static instructions file that cannot see the environment. Those tabs have
  the route and the env but no sentence naming it (their existing hint, where they have one,
  already says to run `<slug>-mcp`). See "For the merge".
- **One socket per project, closed with the container**, not per tab: a tab's end revokes its
  token (the socket then refuses it) and the socket stays for its siblings.
- The container tab's `tabs_files` has no `changed` reading (I1 noted it); `tabs_list` shows no
  `state`/`activity` unless its hooks wrote them.
- The client script only accepts a socket path of plain characters ending in `/tabs.sock`; the
  PowerShell and cmd twins are unchanged (no Windows route), so the twin-message test exempts the
  new `curl …` messages as it does the others.

### Gate status

`scripts/gates-job.sh` on the final tree, every selected gate green: brand, whitespace, `npm run
lint`, `npm run build`, vitest `--changed`, clippy (`-p tabtivity -p app-serverd --all-targets`,
`-p tabtivity --no-default-features --lib`, `-p app-serverd`), `cargo test -p tabtivity -p
app-serverd` (lib 7364 passed, 23 ignored; the review's tree had 7341) and the daemon-lib tests
(7149 passed, 20 ignored). New tests: `local_lane` +6 (the real-curl script test needs `curl`; it
prints a skip line and passes without it), `root_mcp` `container_tabs_grant_matrix` (Linux rows;
non-Linux builds assert the refusal), `sandbox` +3, `agent_hint` +1, `git_bounded` +3. The tabs
lane's other 77 tests and `tabs_lane_grant_matrix` are unchanged and pass. Mutation checks, each
failing the named test: path check removed (`the_container_socket_forwards...`,
`the_cut_network_fences_gain_no_tabs_lane...`), token check removed (`a_token_the_socket_does_not_vouch_for...`),
class check removed (`container_tabs_grant_matrix`, "another class"), `network: none` check removed
(`the_tabs_route_is_for_an_enabled_container...`). `npm run backend:stale` not run (no restart by rule).

### For the merge

- `services/root_mcp.rs` (I-helper will add an arm here too): new `TABS_SOCKET_ENV`; four lines in
  `grant_lanes` just before `if !root_agent { keep_vibe_tools`; new `container_tabs_reaches`,
  `container_socket_admits`, `grant_container_tabs` (+ a non-Linux stub) between `grant_tabs` and
  `cockpit_spawn_of`. Nothing existing was reshaped.
- `services/mcp/tabs_mcp/identity.rs` (the helper-session binding goes here): one new function
  `binding_for_container_spawn` before `cli_name`; `tabs_mcp.rs` re-exports it (2 lines, Linux).
- `services/mcp/cockpit_mcp.rs`: `binding_for_spawn_with` became a one-line call of a new private
  `binding_with(.., container: bool)` (the sandbox guard `opts.sandbox` -> `opts.sandbox != container`);
  new `binding_for_container_spawn`. Behaviour of the old path is unchanged.
- `services/agent/agent_session.rs` (**I4's hook script**): to cover Claude and Codex, the SessionStart
  branch that prints `agent_hint::HINT` should print `agent_hint::HOOK_HINT_CONTAINER`'s extra
  sentence when `<UPPER>_TABS_MCP_SOCKET` is non-empty (sh; no PowerShell twin, Linux containers only).
  `agent_hint.rs` already has the constant and the pattern.
- `docs/filemap_backend.md`: rows `local_lane/`, `sandbox.rs`, `git/git_bounded.rs`.
- `src/lib/untested.ts`: only the `tabs.mcp.lane` text (no new row, no new pill, as I1).
- `docs/help/agent-clis.md` (one paragraph in the messaging section), `docs/context/tab_messaging_mcp.md`
  (new section "Container tabs (Linux)").
- No i18n, `command_class.rs`, `commandClasses.ts` or `lib.rs` change: the Exit arm gained one line in task 0
  (`git_bounded::kill_all_for_exit`); `local_lane::stop_for_exit` already ran there and now also stops the
  container sockets.

### For the security review (grant matrix, socket policy)

Read first: `local_lane/tabs_socket.rs` and `Target::Tabs` in `server.rs` (the order is route, then
token, then body, then upstream); `policy::tabs_route`; `root_mcp::container_tabs_reaches` and
`container_socket_admits`; `sandbox::tabs_lane_mount`, `container_tabs_ready`. Things to try to break:
the folder is bound into the container, so a container process can fill it (disk) but, mounted
read-only, cannot create files in it; the socket file inside is created by the host; a rogue
process in the container cannot replace the socket; the token check uses the process's global store
(`tokens()`), the registration uses the `store` passed to `grant_lanes`: they are the same object in
production and differ only in tests; `serves_tabs()` gates both the mount and the grant, so the
Mobile host and a daemon never serve a socket.

### Flagged for user

- **Nothing about the container route has run in a container.** The six checks above are the first
  live test, in the order given; check 3 (connect through a read-only mount) is the one the design
  rests on.
- Claude and Codex container tabs get the route but no sentence telling them (see "For the merge");
  until that is merged only the other CLIs' hint scripts name `<slug>-mcp call tabs`.
- A container tab whose agent cannot be told apart from a sibling's (tokens in a shared environment)
  can read and send as that sibling (accepted in the plan); it cannot cross a project or a class.
- A hosted server and rootless Podman never get the route (the window serves it).
- Task 0 also ends the phone's uncommitted-files `git status` at quit.

## Review of I5 (finder + verifier)

Branch `tab-coord-i5-fix` (from `tab-coord-i5` at `479b5c717`), worktree
`.claude/worktrees/agent-aa7c021a239ac15ca`. A finder read `c495e1237..479b5c717` (nothing run, no
container runtime); this verifier checked each finding against the code. Never run live: no
container runtime in these sessions, so none of the container route was exercised in a container.

### Commits

1. `e4c1f1157` fix(git-bounded): a registered status probe leaves the quit teardown when its child is reaped (4)
2. `926855299` fix(local-lane): the container socket judges one Authorization, one Host and the one fixed path (5, 6, 7a)
3. `c9089f9af` fix(tabs-mcp): a container tab is granted only after its spawn gates pass, by the real local-model test, over a probe that is bounded (1, 2, 3)
4. docs (this section)

### Per finding

1. **Confirmed, both parts.** (a) `grant_lanes` runs in `launch_prep` before `wrap_pty_options_docker`,
   and `container_tabs_ready` called `up()` (build + create). A Local-models-only project that does
   not cut the network passes `tabs_reaches` and was refused only later by `container_refusal`: token,
   socket and seat existed for a spawn that never ran (the seat is swept at the next PTY exit, but
   `tabs_list` showed it meanwhile). Fix: the grant moved **into** the wrap
   (`root_mcp::grant_container_route`, called after `containers_allowed`, `share::spawn_gate`,
   `container_refusal`, `refuse_in_container` and after the spawn's own `up()`, before the env is read,
   nothing after it can fail); `grant_lanes` grants no container route; `container_tabs_ready(name,
   project)` takes the container the wrap brought up and never builds or starts one. A token minted
   after the `SpawnTokenGuard` was taken is added to it (`SpawnTokenGuard::absorb`, called in
   `launch_prep` right after the wrap), so a spawn that fails later still revokes it. (b) The class test
   was `opts.local_model` only. `container_tabs_reaches` now also refuses `agent_api_keys::is_local_model`
   (local runtime, host-bound uid, `LOCAL_MODEL`/`VIBE_ACTIVE_MODEL` env), `host_runtime`, and a
   Local-models-only project; `binding_for_container_spawn` refuses `is_local_model` too, so such a
   launch can never be seated as `Class::Cloud`. Tests: `container_tabs_grant_matrix` (new rows:
   local runtime, host-bound uid, both env vars, binding refusal, Local-models-only without cut
   network, model server of the machine, `grant_lanes` grants a container tab nothing),
   `the_container_route_is_granted_after_the_wrap_refusals_and_the_containers_up` (order scan of the
   wrap; the probe contains no `up(`), `a_token_minted_after_the_guard_is_rolled_back_with_the_spawn`.
   Side effect, deliberate: the check now runs after `agent_defaults::apply`, which injects
   `VIBE_ACTIVE_MODEL` for a Vibe tab with a default model; such a container tab is read as local (as
   `refuse_in_container` already reads it) and stays out of the lane. See "Flagged for user".
2. **Confirmed.** The lock and the unbounded `exec` were as described. Fix: `container_tabs_ready`
   runs `docker inspect --type container` and the `exec` through `paths::output_within` with a 15 s
   limit (group kill at the deadline, `die_with_parent` on Linux, the same helper the sidecar probes
   use), outside the cache lock (`curl_cached`); only an exit code 0 or 1 is cached (`curl_verdict`;
   a timeout, 126/127 or a signal is `false` for that call only). Not in a sync Tauri command: the
   caller is `launch_prep::prepare` (async, the same thread that already ran `up()`'s docker build
   there); the probes add at most 30 s to a wedged-container spawn instead of holding other
   projects. Tests: `the_curl_probe_keeps_only_a_definite_answer_and_never_holds_the_cache_while_it_runs`.
   Not joined to `down_all` beyond `die_with_parent`: a probe child lives at most 15 s.
3. **Confirmed.** The probe now reads `.Destination`, `.Source`, `.RW` and requires the source to be
   this state dir's folder for this project (as made or canonical) and the mount read-only
   (`parse_lane_probe` with the accepted sources). Test:
   `the_inspect_probe_names_the_container_and_whether_our_socket_folder_is_mounted_read_only` (other
   state dir, other project's folder, a folder below it, read-write, a line with no mode).
4. **Confirmed.** `Registered` outlived the reaped pid. Fix: `settle` learns the status
   (`try_wait`, or `stop`'s wait) with the registry locked and drops the entry in the same section;
   `kill_registered` signals under the same lock. Tests:
   `a_run_leaves_the_registry_when_its_child_is_reaped_not_when_the_readers_are_done` (a session-
   leader grandchild keeps the pipes for the 2 s reader grace; the test failed with the removal
   disabled, then passed), `the_status_probe_registers_with_the_quit_teardown` (runs the real
   `status_of`; fails if it stops using `output_reaped_at_exit`; the source scan is kept).
5. **Confirmed.** `scripts/tabtivity-mcp.sh` accepts exactly `/run/tabtivity-tabs/tabs.sock` (the
   brand-flip allowlisted script spells its names as before) and curls that constant, not the
   variable; the variable only switches the mode on. The test replaces the constant by the host
   socket in a copy, asserts the script names `tabs_socket::FENCE_SOCKET`, and now also refuses
   `/tmp/tabs.sock` and another folder's `tabs.sock`, which the old suffix rule accepted. (Not
   done: `TABS_MCP_SOCKET` is not in `launch_prep::CONTROL_ENV`; with the script fix a planted value
   can only make the command refuse, never redirect the token. Adding it is a one-line change in a
   file outside the range, for the owner of that list.)
6. **Confirmed for `Authorization`** (all forwarded via `MCP_KEEP`, one judged); `Host` is never
   forwarded (the request builder writes its own), so that half was already harmless, refused anyway.
   Fix in `server.rs`: a `Target::Tabs` request with two `Authorization` or two `Host` headers gets a
   400 before the check. Test `the_container_socket_refuses_a_request_with_a_repeated_authorization_or_host`.
7. (a) **Confirmed, fixed:** `ensure` could start a server after `stop_all`. `tabs_socket::shutdown`
   (called by `local_lane::stop_for_exit`) sets a closing flag under the registry lock, which `ensure`
   checks under the same lock. Thread-local in tests (they share one process). `down_all` still calls
   plain `stop_all` (no flag). Test `no_container_socket_starts_after_the_quit_teardown_began`.
   While there: the tests that start or drain the container sockets now take turns
   (`tabs_socket::test_serial`): `stop_all`/`stop_for_exit` in one test could end another test's
   socket (seen once in this review as a `Connection reset`). (b) **Not a bug:** the per-project
   folder must exist before the container does (the engine would create the mount source itself); it
   is an empty 0700 folder named by a hash, one per project ever containerised. Removing it while a
   container may still mount it is worse than leaving it. (c) **Recorded, not changed:** a second
   window on the same state dir would sweep the first one's `tabs.sock`s at its first `ensure`
   (`SWEPT`), exactly as the existing fence lane sockets do (`local_lane::open`); the app has no
   second-window-on-one-state-dir support (token stores are per process, so the second window's
   tokens would not open the first's sockets anyway). The Mobile host never serves tabs, so it
   never sweeps.
8. **Platform, recorded, not fixed.** SELinux enforcing with no `:z` on the mount: the container
   process gets `Permission denied` connecting; Docker Desktop on Linux (the daemon in a VM cannot
   bind or connect a host Unix socket): connection refused. In both the spec check passes, the
   `inspect` probe (source, read-only, destination) and the `curl` probe pass, so the tab **is**
   granted the token and the env; the user sees `<slug>-mcp call tabs tabs_list` fail with a curl
   error (`(7)`/`(56)`/`(37)`) and the hint sentence still telling the agent to use it. Not a leak
   (the token reaches no one); the probe does not keep such a tab out. A connect probe (an `exec`
   of `curl --unix-socket … ` with a bad token, expecting the fixed 401) would, at the price of one
   more exec; not built.

### Edits in the two shared files (for the helper-session branch)

`services/root_mcp.rs` (all inside the I5 block between `grant_tabs` and `cockpit_mcp`'s
`cockpit_spawn_of`, plus two small spots): removed the 4-line container arm of `grant_lanes` (a
comment states why); `container_tabs_reaches` gained two lines and is `#[cfg(target_os = "linux")]`;
`grant_container_tabs` takes a `ready: &dyn Fn(&str) -> bool` and is called by the new
`grant_container_route_in` / `grant_container_route` (Linux only, no non-Linux stub);
`SpawnTokenGuard::absorb` (next to `keep`). `tabs_mcp/identity.rs`: one condition added to
`binding_for_container_spawn` (`|| agent_api_keys::is_local_model(opts)`) and its doc comment. A
helper-session arm in `grant_lanes` merges without touching these; `grant_lanes` itself lost only
the container arm and its comment.
Also touched outside the range: `launch_prep.rs` (4 lines after the wrap call: `absorb`) and the
doc comment of `cockpit_mcp::binding_for_container_spawn`.

### Gate status

`scripts/gates-job.sh` on the final tree: brand, whitespace, clippy (`-p tabtivity -p app-serverd
--all-targets`, `-p tabtivity --no-default-features --lib`, `-p app-serverd --all-targets`),
`cargo test -p tabtivity -p app-serverd` (lib 7371 passed, 23 ignored), daemon-lib tests, all green.
New tests: `git_bounded` +1, `chat_uncommitted` +1, `local_lane` +2, `sandbox` +2 (one replaced),
`root_mcp` +1 (matrix extended). A first run failed on one of my own source scans (a slice end I had
removed); fixed and rerun. No frontend change, so lint/build/vitest were not selected. `npm run
backend:stale` not run (no restart by rule).

### Flagged for user

- **Nothing about the container route has run in a container** (unchanged). The six live checks in
  the I5 section stand; add: after check 1, `docker inspect` of the container must list the mount
  with source `<state>/local-lane/tabs/<hash>` and `RW false`, or the tab is kept out on purpose.
- A container tab on Vibe with a configured default model is read as a local-model launch
  (`VIBE_ACTIVE_MODEL` is set by `agent_defaults::apply` before the wrap), so it no longer gets the
  route. Safe direction; if Vibe cloud tabs in containers matter, the eligibility must be decided in
  `grant_lanes` (before defaults) and carried to the wrap.
- Items 8 above (SELinux, Docker Desktop on Linux): a granted token that cannot connect.
- `TABS_MCP_SOCKET` is not a control variable (`launch_prep::CONTROL_ENV`); harmless now, see 5.

## I3 helper sessions (plan steps 7b, 7c)

Branch `tab-coord-i3` (from `tab-coord-int` at `8523801dd`, the merge of I1, I2 and
I4). Never run live: the app was not started; everything below was read from the
code and covered by unit tests with fakes.

### Spike outcome (plan section 7, "Starting")

Question: can the window start a helper from a record outside `useTabsStore`, and
does the idle gate take a helper target?

1. **A view mounted from a record outside the tabs store spawns.** Yes, by
   reading: `TerminalView` takes every spawn input as a prop (`id`, `cmd`,
   `args`, `env`, `cwd`, `projectId`, `kind`, `scheduleTargetId`) and its only
   store lookup on the spawn path is the "was the tab closed" test on a
   cancelled spawn (`tabsByScope[parts.scope]` by key): a helper's key `h_…` is in
   no scope, so the view reads "closed" and its unmount, like a closed tab's,
   runs `pty_kill` (the registry reaps the process subtree; `RunEvent::Exit`
   kills every registry PTY, so a quit leaves nothing). It registers its input
   under `scheduleTargetId` through `registerScheduledAgentInput`, which is a
   plain map: a helper id works as a key. Mounted with `visible={false}` it opens
   no xterm (a never-shown pane has none), as a background tab.
2. **The idle-gated queue.** `queuePromptForTab` accepts any target string, but
   its delivery is the scheduler's: a schedule row in `agent_tasks.json` that the
   orphan sweep (`agent_schedules_cleanup_orphans`, which lists live bindings from
   the tabs store) deletes and that writes a "Sent prompts" row per notice. A
   helper has no tab, so that route is the wrong one. **The fallback used is
   smaller than the plan's store tab**: the idle gate itself (`idleForDelivery`,
   `settleBetweenSubmissions`) was moved from `AgentScheduleHost` into
   `lib/agents/idleDelivery.ts` and `TabHelperHost` calls it with
   `submitScheduledAgentMessage` on the helper's registered input. Same gate, no
   schedule store, no history row. The asker's side still goes through
   `queuePromptForTab` (an ordinary tab with a schedule target).
3. **`agent_turn::state_of` and hooks for a uid with no saved tab.** Yes: state is
   keyed by the launch uid (`TAB_UID`), which the helper's spawn env carries.
4. **Nothing else looks the spawn's saved tab up** in the spawn path: `grep` of
   `launch_prep.rs`, `agent_session.rs`, `terminal_service.rs` and
   `commands/terminal.rs` for `tab_layout` / `read_tab_in` finds no lookup;
   `cockpit_mcp::binding_for_spawn` is the one (it returns `None` for a helper,
   tested), and `tabs_mcp::binding_for_spawn` now falls back to the helper record.

The plan's fallback (a store tab marked `helperOf` and filtered everywhere) was
**not needed and not built**.

### Built in 7b

- `tab_helpers/session.rs`: `launch(state, id)` (registry binary, `--session-id <uid>`
  for Claude and Gemini like the tab menu, the host's `--model` args, env
  `TAB_UID` only, cwd = the registry folder; no mode flag), `live_by_uid`,
  `live_in`, host books (`Flags`: task sent, saw work, done posted, live since).
- `tabs_mcp/helper.rs`: `binding_for_spawn` (a live helper by uid; the spawn's
  project, PTY id `scope:h_…`, CLI stem, cloud class, no sandbox / local model /
  tmux attach must all match the record, so a tab cannot take a helper's uid),
  `tick_in` (the task stored once as a `tab` message from the asker for a helper
  that enrolled in the asker's scope and class, else the helper ends and the asker
  gets `{event:"helper", status:"failed"}`; `done` once per turn; a helper whose
  session is gone ends; the notices both ways claimed as `Pending::Host`, depth
  kept, Stop holds them, with the wake off).
- `Binding.helper_of` (identity.rs): `may_exchange` lets a helper and its asker
  reach only each other; a helper reads and posts no board, claims nothing,
  reads no file overlaps, asks for no helpers; the user's posts and the idle wake
  skip helpers.
- Window: `tabs_mcp_helper_launch`, `tabs_mcp_helper_tick` (class `client`);
  `layout/TabHelperHost.tsx` mounts the hidden pane for each live helper and types
  the fixed notice through the idle gate.

### Built in 7c

- `tab_helpers/transcript.rs`: `known` / `known_here` (the helpers of the tab
  whose launch uid is the call's `session_id`; the window reads its in-memory
  world, a process with no window reads the file and sees every helper as over),
  `apply` (one `agent` entry per helper: `helper`, `background`, `running` while
  live / `finished`, `subagent = subagent_token(helper id)`, `at` = request time,
  role "cli · model"; older than the first entry of a cut-off reading counted in
  `agents_earlier`; `running_agents` plus live; `version` gets a `+h<digest>`
  suffix, and a changed digest is never answered `unchanged`; no watch while one
  lives), `target` (a handle resolved only among that tab's helpers).
  `TranscriptEntry.helper` is new. Wired into `agent_tab_transcript`,
  `agent_tab_changes` (helper handle only), `mobile_control/headless.rs`
  `transcript_with` and `chat_changes.rs`. Pending requests are never listed.
- Desktop: `TerminalReaderView` finds the open helper in `useTabHelpersStore`
  by handle, scope and parent tab id; `terminalTarget` and the composer's Claude
  `subagent` skip a `helper` step; `helperOpen` makes the composer write into
  the helper's own pane through `submitScheduledAgentMessage(helperId, text,
  {whileBusy: true})` (ended: "This helper has ended", nothing typed); the
  working row has Stop (the CLI family's stop key into the helper's PTY),
  Terminal (a `DialogShell` window the helper's view is *moved* into: it is
  portaled into a per-helper element, so showing it never remounts the session)
  and End (`tabs_mcp_helper_end`). The Board names a helper by its label.
- Phone: `helper` carried through `TranscriptEntry`, `SubagentRef`, turns and
  the open path; the list and index come for free (same data); words typed with a
  helper open are refused with a note and nothing is sent to the parent.

### Commits

1. `f7023e121` wake text six to twelve (i18n + untested row).
2. `141cac21c` 7b: binding, spawn host, delivery both ways, events, ending.
3. `12e4b66f8` 7c backend wrappers (transcript, changes, watch, phone reads).
4. `274d83d14` 7c desktop dock, Chat, Board label, phone.
5. This handoff.

### Deviations (with reasons)

- **Idle gate called directly, no binding-list join.** The plan said the helper's
  binding joins `AgentScheduleHost`'s list. `queuePromptForTab` writes a schedule
  row and a Sent-prompts row and the orphan sweep deletes rows with no tab, so
  `TabHelperHost` calls the same gate (`lib/agents/idleDelivery.ts`, moved out of
  `AgentScheduleHost`) itself. The asker's notices still use `queuePromptForTab`.
- **No `headless::options_for` use.** The launch is built in
  `tab_helpers/session.rs::launch` from the record (registry binary, `--model`
  from the checked model, `--session-id <uid>` for Claude/Gemini, `TAB_UID`
  env, cwd of the request); no mode flag, never the renderer's idea.
- **Parent matched by `session_id` as the launch uid.** For Codex the phone's
  `tab.session_id` may be the CLI's own id, not the uid: the phone's no-window
  reads then list no helpers of a Codex asker (the window path sends the uid).
  Not reproduced live. Helpers are all over with no window anyway, so the
  loss is only a finished row in the list.
- **Not built:** a helper waiting on a decision marking its pill and its
  parent tab's status (the plan's "marks its pill and its parent tab's
  status"). It needs the helper's `agent_turn` state in the store; the user can
  see it through Terminal. Left for a later step.
- **No "Sent prompts" or schedule row for a helper notice** (see the first
  deviation): the notice shows in the helper's own session only.

### Gotchas

- `tabKey` in the Reader is the pane key; the helper's `parentTab` is the saved
  tab id (`paneTab.id`). Matching on `tabKey` finds nothing.
- A helper's view lives in a detached-then-attached element
  (`.tab-helper-slot`); the holder is `display: none`. Anything that reads
  `document` for panes (e.g. a global terminal sweep) will see it only while
  attached.
- `Known::apply` is not applied to a `chat` (earlier conversation) read, nor a
  local-model OpenCode read of another tab: helpers belong to the tab's own
  conversation only.
- The `done` event is posted when the helper's turn state returns to done after
  working once: a helper that never shows `working` (hook missing) never posts
  it; `failed` and ending with the parent still work.

### Gates

`scripts/gates.sh` for the 7c tree: brand, whitespace, lint, clippy x3, `npm run
build`, vitest and both cargo test runs all passed. New tests: Rust
`helper_session` 12, `tab_helpers::transcript` 7; vitest `TabHelperHost` 5,
`ReaderHelperDock` 4, `ProjectBoard` +1, `MobileTerminalSubagents` +2. Not run
live: the app was never started. `npm run backend:stale` reports the running
window predates the backend (and the phone bundle is stale), as expected.

### For the merge (shared files)

- `src-tauri/src/services/mcp/tabs_mcp/identity.rs`: `Binding.helper_of`,
  `binding_for_spawn` falls back to `helper::binding_for_spawn` when the cockpit
  lookup finds no seat, `may_exchange` adds `helper_pair`. Container tabs
  building a `Binding` need `helper_of: None`. `root_mcp.rs` untouched.
- `src/lib/i18n/{en,de,es,fr,it}.ts`: one block of `tabHelper.sendFailed`,
  `sendEnded`, `stopHint`, `terminal`, `terminalHint`, `terminalTitle`, `end`,
  `endHint` and `mobile.subagent.helperDesktop` after `tabHelper.error.unavailable`
  (and `tabsMcp.wakeHelp` six to twelve).
- `src/lib/untested.ts`: `tabs.mcp.helpers` text updated, new `tabs.mcp.helperDock`.
- `docs/filemap_backend.md` (tab_helpers row, new `tabs_mcp/helper.rs` row,
  commands row), `docs/filemap_frontend.md` (`TabHelperHost` row).
- `src-tauri/src/services/command_class.rs` and
  `src/lib/transport/commandClasses.ts`: `tabs_mcp_helper_launch`,
  `tabs_mcp_helper_tick` (both `client`); regenerate on merge.
- `src/components/layout/AgentScheduleHost.tsx`: the idle gate moved to
  `src/lib/agents/idleDelivery.ts` (pure move).

### Flagged for the user

- A helper has the same file access as any tab of the project, its CLI's own
  permission mode and a fresh fence; nothing here widens that, but nothing
  limits what two helpers do to one folder either (file claims are the tab
  lane's, a helper makes none).
- A user message typed into a helper from the Chat is the user's own input and
  does not reset the round counter (only a tab's own input does).
- Never live-tested: the notices, the done event timing on each CLI, the helper's
  first-prompt sequence for Claude vs Codex, and the Terminal window's sizing.

### Click-through to verify live (Linux and any other OS)

1. In a project with an Opus (Claude) tab, set the project's helper switch off
   (default) and tell that tab: "spawn two Codex helpers on a Sol model with
   these tasks ...". A card appears: check both requests, press **Approve all**.
2. Check no new tab appears in the tab bar or cockpit. In that tab's Chat the
   dock under the chat shows two pills (running), and Subagents lists both
   under Running.
3. Open one: its own conversation reads. Type "also cover X" in the message box
   and Enter: it appears in the helper's conversation, not the Opus tab's. Press
   **Terminal**: its raw screen opens in a window; close it, the helper keeps
   running.
4. Let both finish: the Opus tab gets a "done" event and continues by itself
   (also with the wake switch off); the helper's reply is in its inbox.
5. Press **End** on one (or close the Opus tab): its session stops (check `ps`);
   after a restart no helper is running and the stale record shows ended.
6. On the phone: the two helpers are listed in the tab's Subagents and open
   read-only; typing in the composer with one open shows "A helper takes messages
   on the desktop only."

## Finish: helper decision mark and docs

Branch `tab-coord-finish` (from `tab-coord-int` at `d67d67169`). Never run live;
the app was not started.

### Commits

1. `357026815` feat: a helper waiting on a decision marks its pill, row and asking tab
   (plan section 7), with the `docs/help/agent-clis.md` sentence, the five
   dictionaries (`tabHelper.waiting`, `tabHelper.waitingTab`), the register row
   `tabs.mcp.helperDecision` and its pill in `ReaderSubagentDock`.
2. `411608a60` docs: `docs/context/tab_messaging_mcp.md` rewritten to the built state.
3. `4e6bb61bc` docs: file map rows.
4. `988a6ed35` docs: the live-check boxes in `todo/group-s-agents.md`
   ("Tab messaging MCP"; the wake box corrected to the rounds model).
5. this section.

### What the mark is

- **Backend.** `tab_helpers::waits_on_user(uid)` = `agent_turn::state_of(uid)` is
  `decision`. `HelperView.waiting` (live helpers only) and
  `TranscriptEntry.decision` (the asker's reading; absent unless live and
  waiting) carry it; the transcript `version` digest includes the bit, so a
  changed reading is never answered `unchanged`. A process without the window
  marks nothing (`Source::Stored`).
- **Dock pill, Subagents row, phone row.** Read from `entry.decision`
  (`TerminalReaderView` → `DockAgent.waiting`; `subagentsIn` → phone
  `SubagentRef.decision`). Same needs-you mark as a tab (`TabStatusMark`
  `needs-decision`), text `tabHelper.waiting`. The phone answers nothing.
- **Parent tab bar, cockpit roster, header badge.** `stores/tabHelpers`
  refreshes on the `agent-turn` event of a live helper's PTY (no timer);
  `helperWaitsFor` / `useHelperWaits` feed `TabBar.tabStateClassOf` (a
  `helper-waits` class on the decision lamp; outranks working; the tab's own
  decision wins), `useCockpitData.useRosterInputs` (roster state `question`,
  cockpit only, never the phone bridge) and `cockpitBadge` (counted once).
- **Why not `attentionByTab`.** Its `decision` is consumed by action paths
  (`steeringAnswer` would type a digit into the parent's PTY, plus stop,
  fresh-submit, idle delivery and the schedule host). The mark is a display
  merge only.
- **Tests.** Rust: `only_a_live_helper_whose_hook_said_decision_is_listed_waiting`,
  `a_live_helper_waiting_on_the_user_says_so_on_its_entry_and_changes_the_version`,
  `a_process_without_the_window_marks_no_helper_waiting`. Vitest:
  `cockpit/HelperDecisionMark`, `terminal/ReaderSubagentDockDecision`,
  `terminal/ReaderHelperDock` (+2), `mobile/MobileSubagentIndexDecision`,
  `mobile/MobileTerminalSubagents` (+1). Mutation checks (disable TabBar merge,
  the dock mapping, the phone logic, the cockpit override): each failed exactly
  one test.

### Which CLIs report a helper's decision state

Those whose hook or plugin records `decision` into the turn record: Claude and
Codex (shared hook; Codex only when its hooks are trusted), Copilot
(`permission_prompt` / `elicitation_dialog`), Antigravity (the status line's
`tool_confirmation_pending`), OpenCode (plugin: `permission.asked`,
`form.created`). Not: Muse (only working / done / idle), Gemini, Qwen, Cursor,
custom commands. Vibe reports it but is local-model only, and helpers are cloud
class. For a CLI that reports nothing the helper waits unmarked.

### Gaps left

- Popout windows' tab strips, the root strips and the tab hover card do not show
  the helper mark (the helpers store lives in the main window; root has no
  helpers).
- A Codex helper whose hooks are not trusted reports no decision.

### Docs the code contradicted (fixed)

- `docs/context/tab_messaging_mcp.md` said six wakes per tab per hour (code:
  `WAKES_PER_HOUR` 12) and described a "no wake from a woken turn" rule; the
  built rule is the six-hop round bound (`depth`), which a person's input
  resets.
- `docs/filemap_frontend.md` put the helper card bottom-left; the CSS puts it
  bottom-centre.
- The wake box in `todo/group-s-agents.md` said a reply never wakes the sender.
- The I5 handoff says Claude and Codex container tabs get no sentence naming
  `tabtivity-mcp call tabs`; still true (`agent_session.rs` has no container
  hint, only `agent_hint`'s scripts do).

### Gate status

`scripts/gates.sh` (job run after the last code edit; the first run failed on
a test file's type and the register check, both fixed): brand, whitespace,
lint, `npm run build`, vitest (changed), both clippy variants and the daemon's,
`cargo test -p tabtivity -p app-serverd` and the daemon-build test: all PASS.
`npm run backend:stale` reports the running window and the embedded phone PWA
as older than this tree (expected; nothing was restarted).

### Flagged for user

- Everything is still unverified live; the boxes in `todo/group-s-agents.md` are
  the click-through. The container route has never run in a container.
- The decision mark depends on each CLI's hook; list above.
- The Board's round counter and Stop live in the window's memory only.

## Final review

Branch `tab-coord-final`, from `tab-coord-int` at `d67d67169` (the hand merge of
I1 to I5 and the two reviews). One reviewer, no subagents, nothing run live. The
merged tree was gated before any change (all ten gates green: brand,
whitespace, lint, three clippy variants, build, vitest, both cargo test runs), so
no merge broke a build or a test; the seams below were then read by hand.

### Fixed (one commit each, every test failed before its fix)

| Commit | What | Test |
|---|---|---|
| `dfaedfc5f` | `set_project_tab_helpers_auto` was a sync registry write on the main thread; it joins the persist lane beside `set_project_tab_messages_wake` | `persist_lane::only_the_state_file_commands_take_the_lane` |
| `23389903d` | The open I5 merge task: the shared Claude/Codex hook script prints the fixed container sentence (`agent_hint::CONTAINER_TABS_HINT`, host-built, nothing agent-chosen) after the usual hint at SessionStart when `<UPPER>_TABS_MCP_SOCKET` is set. No PowerShell twin (Linux containers only) | `agent_session::the_container_sentence_rides_session_start_only_where_the_route_works` |
| `9a7a556b4` | Closing the asker ended its helpers only through the sweep at the asker's PTY exit. An asker whose CLI exited with its tab kept (read as a respawn) and was closed later had no exit left: its helpers lived on, unbound. `tick_in` now takes `exists` and ends them (`parent_closed`) when the asker is no live member and its saved tab is gone from the layout (plan section 7, "Ending") | `helper_session::a_helper_whose_asker_left_the_layout_after_it_exited_ends_at_the_next_pass` |
| `83103c86d` | A board post marked the hook of every sibling including the poster's own helpers, which read no board: a hint for an empty inbox | `helper_session::a_board_post_leaves_no_hint_for_a_helper_that_cannot_read_it` |
| `db8ab326d` | The implementer's flag "typing into a helper's composer does not reset the round counter" is a bug against plan section 6 (a person's input into the tab starts its rounds over). The composer reported only the asker's PTY (`noteInputFrom` gets the parent's id), so the helper's own depth never reset (the asker's did, and with it a Stop). The Terminal window already reported (TerminalView's own path); the composer now reports `scope:helperId` too | vitest `ReaderHelperDock`: "reports the user's words to the helper as a person's input" |
| `aadf89af7` | `ProjectBoard.tsx` added one `react-hooks/exhaustive-deps` warning (`board?.claims ?? []` fed a `useMemo`); memoised. Evidence: `eslint` on the file before and after (no behavioural test applies) | lint |

### Part A: the helper sessions, checked and found sound

- **Identity.** A helper's binding is decided at spawn from its own record
  (`helper::binding_for_spawn`): the uid in the spawn's env, the PTY id
  `scope:h_…` the host built, the project, the CLI stem and cloud class must all
  match, and a sandbox, tmux-attach, local-model, stamped or non-agent spawn is
  refused. No tool argument, renderer value or agent-controlled env var reaches
  it: the uid is a fresh random v4 that `HelperView` never carries to the
  renderer (only `tabs_mcp_helper_launch` returns it, to the window that spawns).
  `helpers.json` lives in the state dir, not the project folder; records older
  than the process are ended at load, so a stale `live` entry binds nothing.
  `Binding.helper_of` is `None` at every other construction site (identity,
  the container binding, `Sender::binding`); `may_exchange` lets a helper and its
  asker see only each other, another tab's helper handle answers the unknown
  handle's `not_found` byte for byte (tested).
- **One redeem.** Pending to live happens once (`decide` needs `pending`); the
  task is stored once (`task_sent`) and only after the session enrolled in the
  asker's scope, state dir and cloud class, else the asker gets `failed`; the
  first prompt is the fixed `NOTICE`. A second spawn with the same uid needs the
  same PTY id and replaces the first.
- **Conversation, changes and watch.** `tab_helpers::transcript` resolves a
  handle only among the helpers whose `parent.uid` is the call's session id in
  that project. An unknown handle and another tab's fall through to the same
  parent read. The project and session id come from the renderer (the user) or,
  for the phone, from the tab record the host resolved: no agent reaches these
  commands. Pending requests are never listed.
- **Spawn command line.** CLI: `valid_cli_name` (alnum first, `[A-Za-z0-9._-]`,
  at most 32), `is_agent_bin`, installed; model: `agent_defaults::check` (flag-
  capable CLI, at most 256, no leading `-`, no control character) and Codex's
  catalog, again on the card's edits; passed as a separate argv element after the
  CLI's own flag. The launch adds `--session-id <uid>` for Claude and Gemini,
  `TAB_UID` in the env, and no mode flag (tested). It goes through `pty_spawn`
  and `launch_prep::prepare`, so the fence, the scope's agent home and the
  re-derived `sandbox`/`local_only` authority apply like any agent tab's.
- **Rounds.** Every helper delivery (`claim_pair`) needs a `tab` message under
  `MAX_ROUNDS` and no Stop; the task carries the asker's depth; `done`, `failed`
  and `approved` are host events and claim nothing; the wake excludes helpers
  and their messages. parent, helper, parent stops at six hops with the wake off
  (tested). The reset on a person's input is now complete (fix above).
- **Limits and the switch.** 4 pending and 4 live per parent, 6 live per project,
  8 requests an hour per tab, a helper asking is refused, a local or locked asker
  is refused; with the switch on an over-limit request is refused, not queued.
  `auto_enabled` reads the registry's own entry for a JSON `true` only.
- **Lifecycle and store.** Ended at load; closing the asker (fixed above) or End
  ends the record, and the host unmounts the view, whose unmount runs `pty_kill`
  (subtree reaped; the exit teardown kills every registry PTY). A helper is in no
  tab layout, so the tab bar, counts, cockpit rows and phone tab list cannot
  show it (no saved tab carries its id; tested). `helpers.json` is only written
  through `patch_private_json` with id-keyed ops, file first and memory second; an
  unparsable or other-version file is `unavailable` and left alone.
  `stored_of_parent` reads with `unwrap_or_default` but never writes.
- **Phone.** No raw project id, path, tab id, handle or helper uid crosses: the
  Board maps saved tab ids to the phone's public ids and masks text; helper
  entries are the same transcript rows as any subagent; the composer refuses
  words with a helper open.
- **Codex asker on the phone.** The match is by `session_id` equal to the asker's
  launch uid. For Claude and Gemini that is the conversation id; for Codex the
  tab's `session_id` may be the CLI's own id, so no match: **a display gap only**.
  It cannot mis-attribute (a random v4 launch uid equals no other tab's session
  id), but the same gap hits a Claude tab after `/clear` or `/resume` if the
  store's `sessionId` follows the live id.
- **No turn hooks.** A CLI whose hooks never report `working` never posts `done`
  (the parent hears only the helper's own message). The helper's pill stays
  "running" in the dock until it ends, so the user can see and End it; nothing
  waits forever on the asker's side, which is told to end its turn.

### Part B: seams, checked

- `Context`, `Binding`, `NOTICE` (one const, embedded in the sh and PowerShell hook
  scripts, the Copilot script and the JSON helpers; a test pins no `'` and no
  newline), the changed-files probe (`overview_in` and `changed_with` share one
  slot cache, thread and in-flight bound), `i18n` keys (100 new, in all five
  dictionaries, the dynamic `tabsMcp.error.*` and `tabHelper.error.*` used), the
  `UntestedTag` rows (one pill each, `mobile.project.board` through
  `isUntested`), the settings search row for the helper switch, file-map rows,
  command classes (the generated TS is current: gate passed), no new `any`,
  `TODO`, `dbg!` or `console.log`, brand check, privacy check over the whole range
  (13382 added lines), no bare `listen()`, no sync command doing blocking work.
- The phone Board shows a helper's messages and the task as "unknown tab": a
  helper is no tab of the phone, so its saved id has no public id. Flagged below.

### Flagged for user

Design points, each left alone:

1. **A message sent inside the marker's one-minute gap leaves no hint.**
   `note_mail` writes at most one marker a minute per PTY, counted from the last
   *write*, not from the last unread. With the wake off (the default) a tab can
   have an unread message, no hint and no wake until the next message after the
   gap. It stays visible: the cockpit's unread count, the Messages fold and
   Deliver. A fix needs a trailing marker (a timer or a pass that writes it), which
   changes the plan's rule; it is not built.
2. **Helpers in a container project.** The window re-derives `sandbox` from the
   registry, so a helper of a container project is wrapped in the container, but
   `binding_for_container_spawn` knows only saved tabs, so it never enrols: it
   sits idle until the 120 s wait ends it and the asker hears `failed`. Not unsafe
   (the isolation holds, no lane is granted). Either refuse `tabs_helper` from a
   container project up front or give the container route a helper binding.
3. **Container Claude and Codex tabs get no next-prompt or mid-turn hint.** The
   hook script gates the hint on `<UPPER>_TABS_MCP_URL`, which a container tab
   does not have (it has the socket); whether the live-sessions folder with the
   marker is even visible inside the container is unverified. The session-start
   sentence (fixed above) works; the hints are the unknown.
4. **Dead code: `host_claim_in`** (store.rs) is exported and used only by the
   I1 tests; helper deliveries use `helper::claim_pair`. Removing it takes three
   tests with it.
5. **No recovery path for an unparsable `helpers.json`.** `tab_messages.json` has
   Clear; `helpers.json` fails closed (`unavailable` for the scope) and the file
   must be deleted by hand.
6. **The helper's first notice needs depth under six.** An asker whose depth is
   already six or more has the task stored at that depth and the helper's
   `NOTICE` is not claimed; the user's typing resets it, but the window reports
   typing only while the wake is opted in or a helper is live, so typing the
   request itself is not reported before the first helper exists.
7. **Clock jump.** A leftover `live` record with `requestedAt` after this process's
   start (a clock set back) would read as live. Not reachable without a clock
   change; `boot_ms` is taken at the first use of the helper store.
8. **Windows.** A model name is agent-chosen and passed as one argument. For an
   npm shim the app runs the target directly (no shell); for a non-npm `.cmd`
   or `.bat` CLI the launch is `cmd.exe /D /C`, which re-parses `&` and `|`. All
   registry CLIs are npm shims or executables; unverified on Windows.
9. **Phone Board labels** for a helper's messages ("unknown tab"); a label needs
   the backend to name helper senders.

Unverified (never run live, listed so nobody trusts them): all helper timing
(`done` per CLI, the first-prompt order for Claude against Codex, the idle gate's
10-minute wait, the Terminal window's sizing), the hook injection per CLI beyond
the probes, hidden helper panes under the WebKit paint path, and the quit
teardown of a running helper.

### Check live first (in this order)

1. Ask a Claude tab for two Codex helpers (card, Approve all): no new tab in the
   bar, the dock pills, the helpers read their task, `done` reaches the asker,
   the asker continues with the wake off.
2. Type into an open helper from the Chat after a six-hop chain: the board's round
   count drops and the helper takes the asker's next message again.
3. Quit the app with a helper running (`ps` shows nothing left), restart (no
   helper runs, the old pill reads ended).
4. Exit the asker's CLI (`/exit`), close its tab, and see the helper end within
   about five seconds.
5. A container project: ask for a helper (expect `failed` after two minutes), and
   a container Claude tab at session start (the container sentence).
6. A second message inside a minute to an idle tab with the wake off (flag 1).
7. Phone: the Board and a helper's subagent row on a Claude tab and a Codex tab.
