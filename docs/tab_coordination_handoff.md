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
