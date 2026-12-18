# Tab coordination — tab messaging, version 2

> **Status: built 2026-12-18, never run live.** All eleven steps are in code.
> As built: `docs/context/tab_messaging_mcp.md`. Build notes, deviations and
> what is still open or unverified (the container route never ran in a
> container; Antigravity, OpenCode and Muse have no mid-turn hint):
> `docs/tab_coordination_handoff.md`, "Final review". Live checks:
> `todo/group-s-agents.md`, "Tab messaging MCP". Version 1's plan and handoff:
> `docs/done/tab_messaging_mcp_*.md`.
>
> Reviewed against code 2026-12-17

## Why

Several agent tabs already work in one project folder at once, and what they
have for it is a mailbox: list the siblings, send one of them text, read an
inbox. That is not enough to work together:

- A message reaches a tab only beside its next user prompt (Claude alone),
  on the user's Deliver click, or through an opt-in wake that stops after one
  hop. A busy tab never hears "I am about to rebase" in time.
- No tab can see what a sibling is doing or which files it has touched, so
  two tabs edit the same file and find out at commit time.
- There is no way to tell everyone at once ("gates are running", "committed,
  pull before you edit"), and the user cannot say anything in the lane.
- Everything is in memory: quitting the app drops an unread handoff.
- Container tabs of the same project are outside the lane.

Version 2 keeps the lane, its identity model and its security rules, and adds
what is missing. It is **not** a second system: same server (`<slug>-tabs`,
`/mcp/tabs`, `services::mcp::tabs_mcp`), same `may_exchange`, same budgets.

## Decisions (user, 2026-12-17)

1. **Scope:** all four pieces: reliable delivery, awareness, file claims, a
   project board. (Awareness reverses version 1's "no turn state of siblings,
   no presence beyond the list".)
2. **Autonomy:** bounded rounds. The wake stays opt-in per project; a chain
   the user started may run a fixed number of hops before it needs the user
   again, with a visible counter and a stop.
3. **The user's voice:** the user posts from the desktop cockpit, to one tab
   or to all; the phone gets a read-only, masked view.
4. **Members and state:** container tabs of the project join; an agent may
   ask for a helper, always approved on a card; messages and the board
   survive a restart.
5. **Helpers are subagents, not tabs.** Asking an Opus tab to spawn two Sol
   subagents (another CLI, another model) must show them inside that tab,
   where its own subagents show today: no new tab in the tab bar.
6. **Helper approval:** a card by default; a per-project switch, off by
   default, lets helpers start without it, inside the same limits.
7. **Mid-turn delivery:** hooks only. No typing into a busy CLI.
8. **Container tabs:** accepted with identity by token inside the container;
   built last, after a spike and its own security review.

Kept from version 1 without reopening: classes (`locked:<project>`, `local`,
`cloud`) never mix; root console, Host session, Tabby, box, remote, worker,
VM and cut-network tabs stay out; one global switch; only the fixed
`tabs_mcp::NOTICE` is ever typed into a prompt.

## Fixed decisions

Implementers and reviewers may not reopen these.

### 1. Tools

Six tools, strict schemas, unknown keys refused, no scope, project or tab-id
argument anywhere. Refusals stay normal results with a `category`.

| Tool | Change | Result |
|---|---|---|
| `tabs_list {}` | each tab gains `state?`, `activity?`, `claims`, `helperOf?`; `self` gains `claims`; top level gains `rounds: {used, max}` (`used` is the caller's own depth, section 6) | as today plus those keys |
| `tabs_send {to, text, replyTo?}` | `to` is a handle or the literal `"all"` (a board post) | `{status:"queued", id}` |
| `tabs_inbox {ack?}` | messages gain `from.kind` (`tab`, `user`, `host`) and `board: true` on posts; host events carry `event` and structured fields, no prose | as today |
| `tabs_claim {paths, note?}` | new: replaces the caller's whole claim set; `paths: []` releases | `{status:"ok", claims, conflicts:[{handle, label, paths, why}]}` |
| `tabs_files {}` | new: per reachable tab, the uncommitted files its conversation edited | `{status:"ok", self:{changed?}, tabs:[{handle, changed?}], overlaps:[{path, handles}]}` |
| `tabs_helper {task, cli?, model?, label?}` | new: asks the user for a helper subagent on another CLI or model | `{status:"pending", id}` |

- A key the host has no reading for is **absent**, never empty or zero
  (`state`, `activity`, `changed`): a CLI without turn hooks has no `state`.
- `from.kind` is set by the host from the entry point alone: the MCP path
  writes `tab`, the window command writes `user`, the service writes `host`.
  A test sends every tool argument shape and checks none yields `user` or
  `host`.
- The no-leak test of version 1 (no project id, absolute path, tab id, uid,
  tmux name in any reply) covers every new reply shape. Paths in replies are
  project-relative.
- **Wiring.** The new names join `tabs_mcp::TOOLS` and each gets its own
  `ToolPolicy` in `root_mcp_security::tool` (root_mcp_security.rs:388 marks
  every tab tool but `tabs_list` as `write`; `tabs_files` is read-only).
  `refusal_reason` and `INSTRUCTIONS` learn the new categories.
- **Budgets** per saved tab and hour, beside today's 30 sends and 120 list
  or inbox calls: `tabs_claim` 60, `tabs_files` 30, helper requests 8
  (section 7). A `"all"` post is one send, at most 10 posts an hour.
- **Host events never crowd out mail.** A `host` message does not count
  toward the 20-unread cap; it has its own cap of 5 per recipient, and a new
  event of the same kind about the same tab replaces the older. Otherwise a
  sibling could fill an inbox with claim conflicts.

### 2. Persistence

- One file per project: `storage::project_session_dir(scope)` +
  `tab_messages.json` (the same folder as `terminals.json`; the whole folder
  goes with `forget_project_state`, commands/projects.rs:1250; `sessions` is
  among the state paths every fence shadows, agent_fence.rs:1613). Written
  only through `storage::patch_private_json` (storage.rs:173: 0600, process
  and file lock, refuses an unparsable file). Never `read_json(..).
  unwrap_or_default()` plus a write. Precedent: the markup store
  (`markups.rs`).
- Shape `{v: 1, messages: [...], claims: [...]}`. A message stores
  `{id, kind, from?: {tab, class, cli}, to: {tab} | "board", sentAt (ms),
  replyTo?, text | event, depth, readBy: [tab id…]}`. Handles are **not**
  stored: they are re-derived at load (`handle_of`) and still mean nothing
  after a restart. `Message.from` stops being a whole `Binding` and becomes
  that triple; the inbox's `from.handle` and label are derived from it.
- **The window process is the only writer.** `Runtime::serves_tabs` is
  `serves_root && serves_web` (root_mcp.rs:158), true only for the window
  (commands/root_mcp.rs:1068: the Mobile host has no `ctx`, a server daemon
  no web lane), so no other process grants the lane or hosts a member. Both
  only read the file (section 9). No single-instance guard was found, so
  every mutation is an id-keyed patch applied inside `patch_private_json`
  (insert a message, add to `readBy`, remove ids, replace one tab's claims),
  never a write-back of the in-memory copy: a second window process on the
  same state dir cannot erase the first's messages. The in-memory `World`
  stays the working copy for members, budgets, pending notices and the
  scope hold. The order is: validate under the world lock, patch the file,
  then change memory; a failed write answers `unavailable` and changes
  nothing. `Instant` in `Message` and `prune_at` becomes wall-clock ms.
- A scope's file is read on its first use. Unparsable: the lane answers
  `unavailable` for that scope and the cockpit offers Clear (fail closed, no
  silent reset).
- **A restart wakes nothing.** Messages loaded from disk are marked covered
  (`woken`), so the opt-in wake never fires for them; `enrol` leaves the
  hook marker for a tab that has unread mail, so its next prompt carries the
  hint, and Deliver and the board still work.
- Life: read messages 24 h (as today), unread direct messages and board
  posts 7 days. Caps as today (20 unread per recipient, 200 per scope), plus
  50 board posts per scope and class; read ones make room first.
- `purge_scope` (the Local-models-only flip) and Clear delete from the file
  too. Class is stored per message and filtered at read, as today.
- The file is session state: never in the project folder, never exported
  with a project (`project_transfer` reads `terminals.json` only).

### 3. Board and the user's posts

- A board post is one stored message with `to: "board"`, visible to every
  member that passes `may_exchange` with the sender (so per class). Read
  state is the `readBy` list; `ack` of its id adds the caller.
- **An agent's board post never claims a wake.** It sets the mail marker only
  (section 5), so idle tabs see it beside their next prompt and busy ones
  mid-turn where the CLI allows. This keeps a broadcast from fanning out into
  turns.
- The user posts through a new window command `tabs_mcp_post({scope,
  toTabId?, text})` (class `client`, async over `spawn_blocking` like its
  siblings in `commands/tabs_mcp.rs`; text checked by `check_text`). It
  stores a `user` message for a live tab (`not_found` otherwise), or for the
  board once per class that has live members (a user has no class of its
  own), then leaves a notice out for every live recipient exactly as Deliver
  does: the fixed `NOTICE` queued at idle through `queuePromptForTab`. The
  user's text is never typed by this path. This is the one board path that
  starts turns, because the user asked for it.
- The server `INSTRUCTIONS` say: `user` was typed by the user in the app and
  weighs like a prompt; `tab` is a colleague's note; `host` is an event the
  app recorded. A user post resets the scope's round counter (section 6).

### 4. Awareness and claims

All of it is courtesy data: self-reported or agent-writable, shown to agents
and the user as hints, never used to grant or refuse anything.

- **State:** `Member` stores the tab's uid, cwd and since at `enrol`
  (`grant_tabs`, root_mcp.rs:1788, has the `PtyOptions`); `tabs_list` reads
  `agent_turn::state_of(uid)` (`working`, `decision`, `done`, `idle`).
- **Activity:** the sibling's cockpit activity line through
  `cockpit_meta::read_in(path, id, check)` on its seat, keeping it only when
  `activity.spawn == sibling.seat.spawn` and `cockpit_meta::is_fresh` (30
  minutes): the filters `get_info` applies (cockpit_mcp.rs:441) re-applied
  here. Only for siblings that pass `may_exchange`. Works with the cockpit
  lane switched off (the seat comes from the same saved-tab binding).
- **Claims:** up to 20 project-relative paths per tab. A trailing `/` is
  stripped and remembered (it claims a folder), then each path is cleaned by
  `cockpit_results::clean_path` (cockpit_results.rs:85: no `..`, no absolute
  path, no glob or `\ : < > " | ? *`). Overlap is equality or prefix. A claim
  lasts 4 hours from the last `tabs_claim` and ends when the tab is closed
  (not on a respawn). Stored in the same file.
  - `tabs_claim` answers the overlaps with siblings' claims (`why:
    "claimed"`) and with their changed files (`why: "changed"`).
  - The earlier claimant gets a `host` event `{event: "claim_conflict", tab,
    paths}` in its inbox: marker only, no wake, subject to the host-event cap
    of section 1.
  - Nothing is locked and no edit is refused. The fence and the CLI's own
    permission mode are untouched.
- **Changed files:** `tabs_files` runs `agent_changes::changed_paths(cmd,
  project, tab_dir, since, launch_id, local_model)` (agent_changes.rs:283;
  absolute host paths) and then `mobile_control::chat_uncommitted::probe(
  roots, &changed)` (chat_uncommitted.rs: hardened `git status` limited to
  those files, relative paths, a 3 s budget for the whole call, 100 rows
  cap), capped at 50 per tab and cached about 10 s per tab (one run at a
  time per tab). `chat_uncommitted::for_tab` is not used: it needs the
  phone's `ResolvedTab`; `since` comes from the saved tab through
  `discovery::fresh_since` made `pub(crate)`. It covers the CLIs
  `changed_paths` covers (Claude, Codex, OpenCode, Copilot, Cursor) and is a
  floor: shell edits are not attributed. Other CLIs have no `changed`.
- **Keeping a slow call off the shared slots.** A lane call is not async: the
  route admits it, takes a permit from `request_pool(caller)` and runs the
  synchronous `tabs_mcp::handle_message` in `spawn_blocking` holding it
  (commands/root_mcp.rs:418-436); every non-web lane shares one pool of
  `REQUEST_SLOTS = 8`, and a waiter gives up after `PERMIT_WAIT` (8 s) with a
  429. The web lane already has a pool of its own for this reason
  (`WEB_REQUESTS`, `request_pool`, commands/root_mcp.rs:181-194). `Caller::Tabs`
  gets one the same way (4 slots), so a git-status-heavy `tabs_files` can
  starve only the tabs lane, and the call's own 3 s budget, per-tab cache
  and 30-per-hour budget bound it. No async body is needed.
- No background polling. Overlaps are computed when a tab calls `tabs_claim`
  or `tabs_files`, and when the Board is visible in the window.

### 5. Delivery

The rule of version 1 stands: peer text reaches an agent only as a tool
result; the only host-typed or hook-printed text is the fixed `NOTICE`. No
label, count or path joins it.

| When | Mechanism | CLIs | Status |
|---|---|---|---|
| Idle | wake: `NOTICE` queued through `queuePromptForTab`'s idle gate, now with rounds (section 6) | all | in code, one hop today |
| Idle | Deliver, and a user post | all | in code / new |
| Next prompt | hook prints `NOTICE` on the prompt-submit event | Claude in code (the shared script prints it only for `UserPromptSubmit` with `TAB_AGENT=claude`, agent_session.rs:3409 and 3709); each other CLI after its probe | extend |
| Mid-turn | hook reads the `.mail` marker on the post-tool event and returns `NOTICE` as added context | Claude first, then each CLI whose probe passes | new, probe first |

- **Where the hooks are.** One shared sh script and its PowerShell twin in
  `agent_session.rs` serve Claude and Codex (`HOOK_EVENTS` and
  `CODEX_HOOK_EVENTS` already register `UserPromptSubmit` and `PostToolUse`,
  so neither needs a new event). Every other CLI has its own script:
  Copilot's `copilot_session/turn.sh` (its events include `postToolUse`),
  Antigravity's `antigravity_session` (`PreInvocation`), Muse's
  `muse_session/hook`, OpenCode's plugin in `opencode_session`. A CLI's row
  is switched on in its own file; the sh and PowerShell twins of the shared
  script change together.
- **Probe before code.** No repo evidence yet that a post-tool hook's output
  reaches the model for any CLI. `scripts/verify-cli` makes it a cheap test
  where a stub exists: `stub_anthropic.py`, `stub_openai.py` and
  `stub_gemini.py` log every `STUBMARK-<WORD>` a request carries ("what a
  hook injected") and a `STUB:CALL` prompt makes the model call a tool. So
  the probe (Claude `PostToolUse` `hookSpecificOutput.additionalContext`;
  Codex `PostToolUse` and `UserPromptSubmit`; Antigravity `PreInvocation`
  `injectSteps`) registers a hook that prints a marker word, runs a
  tool-calling turn and reads the log for the marker in the next request:
  no login, no paid turn. Copilot, Muse and OpenCode have no stub: their
  probe needs a signed-in run. A CLI's row is switched on only with its
  probe recorded in `docs/third_party_update_checklist.md`. An unprobed CLI
  keeps idle delivery only.
- **Marker rule.** `tabs_send` writes the marker (`agent_turn::note_mail`) at
  most once a minute per recipient while it has unread mail, and the next
  inbox read clears it (`agent_turn::clear_mail`). A printed hint does not
  block a wake: the hook removes the marker itself and the host cannot see
  that, so a hint must never be what keeps a tab from being woken. A busy
  tab gets at most one mid-turn hint a minute, however many messages arrive.
- Codex: no new hook event is registered (a new one would make the user trust
  hooks again); if the probe needs one, flag it instead of adding it.
- **Not used**, with the reason recorded so nobody re-derives it:
  - Typing `NOTICE` into a busy CLI's own queue (`whileBusy`): version 1
    excluded it on purpose; a typed line during a decision prompt can answer
    the wrong question.
  - A stop hook that blocks with a reason: the host would decide that an
    agent keeps going, which is next to choosing its mode, and it needs its
    own loop bound.
  - A long-held `tabs_wait` call: lane calls share 8 blocking slots, wait
    8 s for one and live inside a 30 s socket (`commands/root_mcp.rs:181-197`),
    and no CLI's MCP timeout is known. An agent that waits for a reply ends
    its turn; the wake brings it back.

### 6. Bounded rounds

- `woken_turn: bool` becomes `depth: u8` on `Member`, and `from_woken_turn`
  becomes `depth` on `Message`. A `tab` message carries its sender's depth at
  the send; `user` and `host` messages carry 0.
- **Depth travels with reading, whatever the path** (wake, hint or a plain
  `tabs_inbox`): after a read the member's depth becomes the highest of
  `message.depth + 1` over the `tab` messages returned, and 0 when a `user`
  message was returned (the user started that chain). Host events and board
  posts by the user change nothing; a read that returns no `tab` message
  leaves it as it was.
- A wake is claimed only for a `tab` message with `depth < MAX_ROUNDS` (6).
  So a chain the user started runs at most six hops, and a mid-turn hint
  cannot be used to start an unbounded one. One notice out per tab stays.
- **Only a person resets it.** A person's input into the tab
  (`tabs_mcp_human_input`), the user's Deliver click for it, or a user post
  to it sets depth to 0. **Host-made deliveries do not** (helper deliveries,
  section 7): they leave a notice out like Deliver does but keep the depth,
  because copying Deliver's `woken_turn = false` (`deliver_claim_in`) would
  let parent -> helper -> parent run forever.
- **The window must report the typing even with the wake off**, or depth
  would only ever rise in a project that uses helpers but not the wake:
  `lib/window/tabsMcp.ts` reports while any project opts in to the wake or
  any helper is live (today only while one opts in, `setTabMessagesWakeActive`).
- Wake budget per tab rises from 6 to 12 an hour, or a six-hop chain between
  two tabs stalls on the budget instead of the bound.
- **Stop:** the Board shows `round n of 6` for the scope (the highest live
  depth) and a Stop button. Stop sets an in-memory hold: no wake and no
  helper delivery is claimed in that scope until the user types into one of
  its tabs, posts, or presses Resume. Messages keep flowing; only the
  automatic turns stop.
- The per-project opt-in (`tab_messages_wake` in `projects.json`) is
  unchanged and still off by default; with it off a message starts no turn,
  except a helper delivery (section 7), which obeys the same depth rule and
  the same Stop.

### 7. Helper subagents

A CLI's own subagent tool starts only that CLI's models. `tabs_helper` is
the way across: an Opus tab asked for "two Sol subagents" calls it twice
with `cli: "codex"` and a Codex model whose name ends in `-sol`.

- **What a helper is.** A real fenced agent session of its own (its own PTY,
  uid and identity), same scope as the asker, **cloud class only** in this
  version: a Local or Locked asker gets `unavailable` (local-model tabs have
  their own driver launch, `localLaunch`, not built for this). It is never in
  the tab bar, the layout, any tab count, the cockpit rows or the phone's tab
  list.
- **Where its record lives: `helpers.json` beside `tab_messages.json`, not in
  `terminals.json`.** A record in `tab_layout` would be closed by the first
  client that does not carry it (`workspace::merge` closes a held tab a
  client's snapshot omits once its base has seen it, workspace.rs:403-415),
  and `tab_layout` is read by about 25 backend files and `tabsByScope` by
  about 90 frontend files, each of which would need a filter. The nearest
  existing notions are all ordinary tabs: hidden groups park tabs that are
  still counted and listed (`hiddenGroupsByScope`), the overlay agent dock
  draws a root tab that sits in the root console's strip, headless creates
  write ordinary `tab_layout` records. So the store is its own, written
  through `patch_private_json`: `{v: 1, helpers: [{id, parent: {tab, uid},
  cli, model?, label, task, args, cwd, uid, requestedAt, state, endedAt?}]}`,
  `state` one of `pending`, `live`, `ended`, `id` = `h_` + 16 hex. It goes
  with the project's session folder and when the parent tab is closed.
- **Identity.** `cockpit_mcp::binding_for_spawn` does not work for a helper:
  it reads only `terminals.json` and wants exactly one saved agent tab
  (cockpit_mcp.rs:72-80), so it returns `None`. `tabs_mcp::binding_for_spawn`
  gets a second lookup: the helper whose `uid` is the spawn's `TAB_UID`,
  giving a `Binding` whose `seat.id` is the helper id; `Member` carries
  `helper_of`. A helper holds the tabs lane only (no cockpit lane, so no
  `tab_set_*`); its label comes from `helpers.json` (`saved_label` reads
  `terminals.json`). A wake claim for a helper seat is a helper id, which the
  window hands to its helper host, never to a schedule target.
- **It shows where subagents show today, through the same data.** The
  desktop Chat and the phone read a parent's conversation through
  `agent_tab_transcript` (commands/agents.rs:1653, which the phone's
  window-open path also calls, `MobileBridgeHost.tsx:3429`) and, with no
  window, `mobile_control/headless.rs:358`. A new `services::tab_helpers`
  wraps both calls (not `agent_session_transcript`, which is per-CLI file
  reading): it adds one `agent` entry per helper of the tab whose uid is the
  call's `session_id` (`readerRequest` sends `tab.sessionId`, the launch uid)
  and only when the parent read is `available`. The entry: `subagent` =
  `agent_transcript::subagent_token(helper id)` (a 16-hex digest, so
  `is_subagent_token` accepts it everywhere), `text` the task, `role` the CLI
  and model label, `at` the request time, `running` while the helper lives
  **and `background: true`**, because `subagentAtWork` (mobile-web
  `terminal/subagents.ts`) keeps a running entry at work after the parent's
  turn ends only for a background one, `finished` once ended, and a new
  `helper: true` field on `TranscriptEntry` (agent_transcript.rs:130) that
  `SubagentRef` carries. Entries go in by `at`; one older than the first
  entry returned is not listed but counted in `agents_earlier`; live ones
  also in `running_agents`, which `running_subagents` otherwise reports for
  Claude only. The read's `version` gets a digest of the helper states
  appended (a changed digest forces a full read) and `watched` stays false
  while a helper lives, so the Reader's own clock rereads.
- **Opening it.** A call with a `subagent` token that names a helper of that
  tab is answered by `agent_session_transcript(helper.cli, project,
  helper.cwd, since, helper.uid, None, ..)`, so a Codex helper under a Claude
  parent reads through its own CLI's reader: that function is stateless over
  `(cmd, launch id)`. `agent_tab_changes` (Diffs) and the watch arming
  (`arm_transcript_watch`) resolve the token the same way; the 16-hex
  token check stays, and a token is only ever resolved among that tab's own
  helpers. A Claude-only branch must not meet a helper:
  `terminalTarget = claudeTab && openStep …` (TerminalReaderView.tsx:2895)
  and `sendToSubagent` drive Claude's own footer, so they skip a `helper`
  step.
- **Talking to it (desktop).** With a helper open, the composer's target
  becomes the helper's PTY and CLI family (its own bracket-paste and
  idle rules, `agentInputWrites`), a plain session write and not
  `subagentInput.ts`' footer walk. Stop is the Reader's existing stop for the
  helper's CLI family aimed at its PTY; End closes it (`pty_kill` reaps the
  subtree). An open helper has a Terminal view of its raw screen, for a
  sign-in or a permission dialog; a helper waiting on a decision marks its
  pill and its parent tab's status. The phone lists and reads a helper like
  any subagent but cannot write to or stop it in this version.
- **Asking.** `tabs_helper` stages a request the way the print lane does
  (in-memory store with the lane's changed event, `commands/print_mcp.rs`;
  card host `PrintRequests.tsx` with `stores/printRequests.ts` as the
  pattern). One card per asking tab lists all its pending helpers: the
  asker's label, each helper's CLI, model and full task as plain text;
  Approve all, or each.
  - `cli`: an installed registry CLI (`agent_registry`), default the
    asker's own.
  - `model`: optional, passed as `--model` where the CLI has the flag
    (`agent_defaults::model_flag`, made `pub(crate)`), checked by
    `agent_defaults::check` (flag-capable, at most 256 characters, no leading
    `-`, no control character) and, for Codex, against
    `agent_defaults::discovered_models`. No other CLI has a backend model
    list, so the user sees the model on the card and may change CLI and model
    there; a wrong name shows as the CLI's own error in the helper's
    conversation. No Ollama model is involved, so no `MODEL_ARG` row.
  - Limits: 4 pending and 4 live helpers per parent, 6 live per project, 8
    requests per tab per hour. A helper cannot ask for a helper.
  - **Skipping the card** (user decision 6): `tab_helpers_auto` in
    `projects.json`, off by default, never mirrored into the tree, set from
    Manage CLIs beside the wake switch (`TabsMcpSettings.tsx`, `stores/
    projects.ts`, `set_project_tab_helpers_auto`, a `command_class` row and
    a settings search row). With it on, a request inside the limits is
    approved by the host at once with the CLI and model as asked; the helper
    still shows in the dock from its first second, and a request over a
    limit is refused, not queued for a card. The host re-reads the switch on
    every request; only a JSON `true` counts.
- **Starting (window only).** Approve (`tabs_mcp_helper_decide`, `client`)
  writes the record and returns the launch options built backend-side from
  it (`headless::options_for`, made `pub(crate)`: argv from the registry,
  `--model`, the uid env, the project folder as cwd, `agent: true`, the
  project id; never taken from the renderer's idea of the helper). A new
  `TabHelperHost` in `AppShell` (a sibling of `TabMessagesHost`) spawns them
  with `pty_spawn` (commands/terminal.rs:55), so `launch_prep::prepare` (the
  privacy gate, the scope's agent home, the fence, the hooks, the lane
  grants) stays the one launch path, and mounts the helper's view hidden
  through the view component a tab uses, because the idle gate that types a
  notice safely (`scheduledAgentInput`, registered by a mounted
  `TerminalView`, TerminalView.tsx:1229) lives in that view and
  `AgentScheduleHost` reads its bindings from `tabsByScope`
  (AgentScheduleHost.tsx:88). **Step 7b opens with a spike**, code kept only
  if it holds: (1) a view mounted by that host from a record outside
  `useTabsStore` spawns, renders and registers its input; (2) a
  `stores/tabHelpers.ts` binding list can join `AgentScheduleHost`'s, and
  `queuePromptForTab` accepts a helper's target; (3) `agent_turn::state_of`
  and the hooks work for a uid with no saved tab; (4) nothing else looks the
  spawn's saved tab up (`launch_prep.rs` does not; read `agent_session` and
  `terminal_service`). If it fails, the fallback is a store tab marked
  `helperOf` that is never written to the layout or the workspace sync and
  is filtered at the tab bar, the counts and the cockpit roster: say so to
  the user, with the list of filters, before building it.
- **Delivery both ways, and the first prompt.** No draft text is spawned: the
  helper's first prompt is the fixed `NOTICE`, typed through that idle gate
  once the helper enrolled in the asker's scope and class, and the task
  arrives as a stored `tab` message from the asker. Wrong scope or class:
  nothing is delivered and the asker gets `{event: "helper", status:
  "failed"}`. **The approval covers delivery both ways:** the notice to the
  helper and the notice for a helper's message to its parent are left out as
  Deliver does, with the project's wake switched off too, through a claim of
  their own (`Pending::Host`, claimed for messages between a helper and its
  parent only; `TabMessagesHost` claims for any scope with a live helper, not
  only opted-in ones). They never reset depth, and Rounds and Stop apply
  (section 6).
- **Reporting back.** `tabs_list` shows `self.helperOf`, and the server text
  tells a helper to send its result to that tab. When a helper's turn ends
  (`agent_turn` goes `done`) the host adds `{event: "helper", status: "done",
  tab}` to the parent's inbox, so a helper that forgets still reports.
- **Ending.** The user ends a helper from its row. `TabHelperHost` ends a
  helper when its parent's saved tab is gone from the scope (the
  `workspace:patch` `closed` op, `WorkspacePatchHost.tsx`; a respawn is not a
  close), through the same kill every tab uses; a quit ends them like every
  spawn. An ended helper's record stays (`ended`) so its conversation is
  readable from the parent's Chat until the parent tab is closed. **A helper
  does not come back after a restart**: the record reads `ended`, the
  conversation stays readable, a new request starts a new one. (A CLI's own
  subagents do not either.)
- A helper keeps its own fence and its CLI's own permission mode. No tool
  closes, steers or types into another tab.

### 8. Container tabs

The one piece that changes the grant matrix; it runs last and gets its own
security review. Facts today: a container tab has no binding
(`cockpit_mcp::binding_for_spawn` returns `None` for `opts.sandbox`,
cockpit_mcp.rs:70), every lane arm in `grant_lanes` and `apply_tabs_to_spawn_with`
refuses a sandbox spawn (root_mcp.rs:1288, 1759), and the host's loopback MCP
port does not exist in the container's network. **Linux only** (Docker or
Podman, `sandbox::Engine`): a Unix socket cannot be bind-mounted through
Docker Desktop's VM, and `local_lane` is Unix-only. macOS and Windows
container tabs stay out of the lane.

- **Route:** one Unix socket per project, in a per-project folder under
  `<state_dir>/local-lane/`, bound into that project's session container at
  a fixed path under `/run` by a new read-write `-v` in the container's
  create args (sandbox.rs:380-395; secret env values already stay off the
  `docker exec` argv, `is_secret_exec_env`, which already lists
  `TABS_TOKEN_ENV`). Host side reuses `local_lane::server::LaneServer`, but
  `Target::Mcp` forwards the shared `policy::MCP_ALLOWED`, which the
  cut-network fences also use (`/mcp/cockpit`, `/mcp/help`, `/mcp/markup`,
  policy.rs:236; a test asserts `/mcp/tabs` is not there): the container
  socket needs its own target variant with the single path `/mcp/tabs`, and
  a check that the bearer's session is bound to this project (a token whose
  binding is another project's is refused on this socket). Its life follows
  the project's container (`sandbox` up and down) and `stop_for_exit`.
- **Client:** the agent bin dir is already mounted into the container
  (sandbox.rs:487, 1006), so `<slug>-mcp` is there. Its `call tabs …` gets
  `curl --unix-socket` when a socket env var is set, in
  `scripts/tabtivity-mcp.sh` and a drift check in `agent_bin.rs`; the `.cmd`
  and `.ps1` twins stay unchanged (no Windows route). No native MCP wiring
  inside a container in this version: every CLI wants an HTTP URL. No `curl`
  in the image: the tools hint is not printed and the tab stays out.
- **Grant:** a separate arm in `grant_lanes` (the shared `project_lanes`
  guard excludes `opts.sandbox`), with a binding that takes a sandbox spawn
  by its `TAB_UID` (the saved record exists in `tab_layout` as for any tab)
  and an `off_host` carve-out limited to a local project's own session
  container. VM, remote and worker tabs stay out. A container whose network
  is cut stays out, as cut tabs do. Container agents are cloud class (local
  models stay on the host), so a Local-models-only project grants nothing.
- **Identity inside a container is the token alone**, as on Windows: tabs
  exec into one shared container and can read each other's environment, so
  one container tab can pose as a sibling container tab of the same project.
  It cannot reach another project or another class. Recorded as accepted.
- An existing container gets the mount only when it is next created. A
  rootful Docker with a remapped user namespace may deny the socket: the
  spike covers it, the tab then stays out.

### 9. Phone

Read-only, after persistence. The route runs in the Mobile host, another
process that only reads the file (the markup objects work the same way:
"files under the state dir, so the host answers from them itself, window open
or not", `host/markup_objects.rs`). A route module in the shape of
`host/markup_objects.rs`: authenticate, `catalog` with `Catalog::for_device`,
project by public id, a filtered project answers like an unknown one. Tab ids
map to public tab ids, text passes `shell_mask` (a floor: agent text can still
carry odd tokens), handles never cross, helpers appear as the parent's
subagents (section 7), not as tabs. The phone project view gets a Board
screen: posts, direct messages, claims, read state. No write path. New shapes
go in `protocol.rs` and `mobile-web/src/api.ts`.

## Steps

Each step is one commit unit, gates green. `tabs_mcp.rs` is hot: steps 1–5
are serial. Each user-visible step carries its `docs/help/` paragraph, its
`UntestedTag` row in `lib/untested.ts` and, for a new setting, its
`SEARCH_INDEX` row in the same commit (AGENTS.md); step 11 keeps only the
context doc and the maps.

1. **Store and persistence.** First split `tabs_mcp.rs` (805 lines, tests in
   `tabs_mcp/tests.rs`) into submodules (`persist`, later `claims`, `files`,
   `rounds`) with no behaviour change. Then wall-clock times, the file, load
   on first use, patch operations, loaded messages covered, the `enrol`
   marker, purge and Clear on disk, round-trip and fail-closed tests.
   `services/mcp/tabs_mcp*`, `storage` helpers as they are.
2. **Kinds, board, rounds.** `from.kind`, `to: "all"`, `readBy`, `depth` and
   `MAX_ROUNDS`, `Pending::Host`, the host-event cap, the scope hold, wake
   budget 12. `tabs_mcp`, `commands/tabs_mcp.rs` (`tabs_mcp_post`,
   `tabs_mcp_hold`), `command_class` rows and the regenerated
   `commandClasses.ts`.
3. **Awareness.** Uid, cwd and since on `Member` (`grant_tabs`), `state`,
   `activity` in `tabs_list`; the sibling projection of `cockpit_meta`.
4. **Claims and files.** `tabs_claim`, `tabs_files`, the `root_mcp_security`
   rows, the tabs request pool in `commands/root_mcp.rs`, the path cleaner
   shared with `cockpit_results`, `discovery::fresh_since` and
   `chat_uncommitted::probe` made reachable, the per-tab cache, overlap
   events.
5. **Server text.** `INSTRUCTIONS` and the `<slug>-mcp` line in
   `agent_hint.rs` (`tools_hint!`, which already names the messages): kinds,
   when to claim, post to all before a rebase, a long gate run or a commit;
   end the turn to wait for a reply.
6. **Window.** The project Board and the composer; the Messages fold shows
   kinds and links to the Board; the human-input gate of section 6. Copy the
   Messages fold's frame and rows (`CockpitMessages.tsx`). i18n in all five
   dictionaries (en, de, es, fr, it), `PaneVisibleContext` gating. The
   Board's design is settled (user, 2026-12-18):
   - **Place:** a project's row in the cockpit's Projects view
     (`CockpitProjects.tsx`) expands into its Board. Not a new cockpit view,
     not a switch in Now's detail pane.
   - **Content, top to bottom:** the claims (tab label, paths, a warning where
     two tabs claim or changed the same path); then ONE timeline in time order
     holding everything: board posts, the user's posts (marked as yours),
     direct messages between tabs and host events, each with sender and
     recipient and read state; then the composer: `To: All tabs | <one tab>`,
     a text field, Post.
   - **On the project's row itself:** `round n of 6` and Stop / Resume, shown
     only while a chain runs or the scope is held.
   - **The tab's Messages fold in Now's detail pane stays**
     (`CockpitMessages.tsx`): it also shows the board posts that tab can
     read, shows kinds, and has an "Open board" link that goes to the
     project's Board.
   - Rows reuse the fold's frame and row style (no new visual language). All
     agent-written text is plain React text: no links, no markdown. The
     untrusted-text line ("written by agent tabs, not by you") stays; the
     user's own posts are told apart from it.
7. **Helper subagents.** Three commits:
   a. the request store, `tabs_helper`, the card host and `tab_helpers_auto`,
      `tabs_mcp_helper_requests` / `_decide` / `_end`, the limits and model
      checks, `helpers.json`;
   b. the spike, then the helper's binding, spawn host, idle-gated
      delivery both ways, `Pending::Host`, ending with the parent;
   c. `services::tab_helpers` and the transcript, changes and watch
      wrappers, the `helper` entry field, the dock, and Send / Stop /
      Terminal for an open helper on the desktop Chat; the phone lists and
      reads helpers.
8. **Delivery probes, then hooks.** The `verify-cli` probes, checklist rows,
   then the mid-turn and next-prompt branches, per CLI behind its probe, in
   that CLI's own hook file (section 5). The marker rule of section 5.
9. **Phone Board.** The route, masking, the screen in `mobile-web/`,
   `npm run mobile:bundle`.
10. **Container tabs.** A short spike first (the mount, `curl
    --unix-socket`, a refused cross-project token, rootless Podman and
    rootful Docker); if it holds, the route, the grant and the review. A
    spike that does not hold goes back to the user instead of into code.
11. **Docs.** `docs/context/tab_messaging_mcp.md` rewritten to the built
    state, filemap rows, `todo/group-s-agents.md` boxes with the platform
    pairs.

## Tests

- Store: round trip; an unparsable file answers `unavailable` and is not
  overwritten; a failed write changes nothing; purge and Clear remove from
  disk; a restart keeps unread, re-derives handles, wakes nothing and leaves
  the hook marker; old in-memory-only state needs no migration; two
  processes patching one file lose no message.
- Kinds: no tool argument yields `user` or `host`; a `user` post is refused
  from any non-window caller.
- Board: a post is visible only within the class; never claims a wake;
  `readBy` per member; the 50-post cap evicts read posts first.
- Rounds: a two-tab chain stops at six hops; a mid-turn read raises depth;
  a `user` message, human input, Deliver and a user post reset it; a helper
  delivery does not (a parent -> helper -> parent loop stops at six, wake
  switched off); a read with no `tab` message leaves depth alone; Stop holds
  the scope, helper deliveries included; the one-notice-out rule still holds.
- Host events: 20 claim conflicts leave 20 unread slots free; a repeat event
  replaces the older.
- Awareness: stale activity (over 30 minutes) and another spawn's activity
  are absent; a CLI without hooks has no `state`; another class's notes are
  never returned.
- Claims: cleaning refuses `..`, absolute paths and globs; a trailing `/`
  claims a folder; prefix overlap; expiry at 4 hours and at close, kept
  across a respawn; the conflict event wakes no one.
- Files: project-relative, capped, cached; no `changed` for an uncovered CLI;
  a call over its 3 s budget answers partial; a held tabs pool does not
  refuse a help or schedule call.
- Helper switch: off, every request waits for the card; on, a request
  inside the limits starts without one and one over a limit is refused; an
  in-folder `project.json` cannot turn it on.
- Helper: limits; a helper cannot ask; a Local-class asker is `unavailable`;
  a bad model name is `invalid`; the task is delivered only to a session that
  enrolled in the asker's scope and class; no draft text; the binding of a
  helper spawn resolves by uid and `cockpit_mcp::binding_for_spawn` still
  refuses it. A helper record never appears in `terminals.json`, the tab bar,
  the layout, a tab count or the phone's tab list; the parent's transcript
  reading lists it as a background `agent` entry beside the CLI's own
  subagents, also after the parent's turn ended and under a non-Claude
  parent; its token opens its own conversation (a Codex helper under a
  Claude parent) and nobody else's; the `unchanged` answer is not given while
  a helper's state moved; closing the parent ends it; a restart leaves it
  `ended`.
- No-leak: every new reply shape serialised and checked, as in version 1.
- Grant matrix (`tabs_lane_grant_matrix`, root_mcp/tests.rs:3669): unchanged
  rows still refuse; the container row grants only the project's own
  container and only `/mcp/tabs`; the cut-network relay still refuses
  `/mcp/tabs`.
- Hooks: the sh and PowerShell twins print the same bytes; no marker, no
  output; an inbox read clears both marker copies; at most one marker a
  minute per tab.
- Phone: a filtered project answers like an unknown one; no raw id or
  absolute path in any payload; text is masked.

## Manual verification (user-run, after loading a build with this backend)

`npm run backend:stale` first. In a local project with two Claude tabs and
one Codex tab, wake switched on for the project:

1. Tab A: "claim `src/a.ts`, then tell everyone you are refactoring it."
   The Board shows the claim and the post; tab B, mid-turn, mentions the
   post without being prompted (Claude, if its probe passed).
2. Tab B: "claim `src/a.ts`." It reports the conflict; A's inbox holds the
   event; nothing was typed into A.
3. Ask A to settle an interface with the Codex tab. The Board counts rounds
   and the exchange stops at six. Press Stop earlier: it stops at once; type
   into a tab: it runs again.
4. Post "stop editing, I am rebasing" to all from the Board. Each tab reads
   it as yours.
5. Quit and reopen the app: unread messages, the board and the claims are
   still there, and no tab is woken by them.
6. In an Opus tab: "spawn two Sol subagents, one for the tests and one for
   the docs." One card lists both; Approve all. No tab appears in the tab
   bar: both show in that tab's subagent dock with their CLI and model, open
   like any subagent, take a message, and their results come back to the
   Opus tab, which goes on by itself, also with the wake switched off.
7. Phone: the project's Board lists the same traffic, paths masked; the
   helpers show as that tab's subagents.
8. A container project (Linux): its tabs list each other and exchange a
   message; a tab of another project is `not_found`.

## Open for the user

Defaults the plan assumes; each can change without reshaping the rest.

- Six rounds, 12 wakes per tab per hour.
- Unread messages kept 7 days on disk, read ones 24 hours.
- No stop hook that makes an agent continue.
- A helper works in the project folder, as an unisolated subagent does; a
  helper in its own git worktree is not in this plan.
- Helpers are cloud class only, do not come back after a restart, and the
  phone cannot message or stop one.
- Container tabs are Linux only.
- To-do board claims by agents are out of this plan (`todo_*` is root-lane
  only today and has no assignee field).

## Organisation

Mixed risk, few larger implementers, one worktree, serial where
`tabs_mcp.rs` or the helper files are shared. At most three agents at once.

| Agent step | Plan steps | Main files |
|---|---|---|
| I1 backend core | 1–5 | `services/mcp/tabs_mcp*`, `commands/tabs_mcp.rs`, `commands/root_mcp.rs`, `services/root_mcp.rs`, `root_mcp_security.rs`, `cockpit_meta.rs` |
| I2 window and helper requests | 6, 7a | `components/cockpit/`, `stores/tabMessages.ts`, `lib/window/tabsMcp.ts`, the card host, `TabsMcpSettings.tsx`, `services/mcp/tab_helpers*` |
| I3 helper sessions | 7b, 7c | `components/layout/TabHelperHost.tsx`, `AgentScheduleHost.tsx`, `commands/agents.rs`, `agent/agent_transcript.rs`, `mobile_control/headless.rs`, `terminal/TerminalReaderView.tsx`, `ReaderSubagentDock.tsx` |
| I4 delivery and phone | 8–9 | `services/agent/agent_session.rs` and the CLIs' own hook files, `scripts/verify-cli/`, `mobile_control/host/`, `mobile-web/` |
| I5 container tabs | 10 | `local_lane/`, `sandbox.rs`, `services/root_mcp.rs`, `scripts/tabtivity-mcp.sh` |

- I1 lands first. I2 and I4 then run in parallel (disjoint files apart from
  i18n, the filemaps, `command_class` and `untested.ts`, which they list in
  the handoff for one merge); I3 follows I2 (it builds on 7a's store and
  commands); I5 can start after I1 and is reviewed last. Step 7 is the
  largest piece outside the backend core: if I3 runs low it stops after the
  spike and 7b at a green commit and a fresh agent takes 7c.
- Reviews: an independent finder and verifier after I1 (identity, kinds,
  class filter, persistence, rounds) and after I5 (grant matrix, socket
  policy); one pass over I3's helper identity and transcript resolution; one
  final review over the whole range; step 11 by the main agent.
- The probes of step 8 need signed-in CLIs for Copilot, Muse and OpenCode;
  Claude, Codex and Antigravity run against the stubs. Where a probe cannot
  be run from an agent session, the CLI's row stays off and is flagged for
  the user.
- Handoff file: `docs/tab_coordination_handoff.md`.
