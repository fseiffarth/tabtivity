# Tab messaging MCP

Agent tabs of one local project coordinate through a lane Tabtivity routes
outside their fences: plain-text messages, a board, file claims, awareness of
each other's state, and helper subagents on another CLI. Every message is
visible to the user, who can post into the lane too. Plan and the user's
decisions: `docs/tab_coordination_plan.md`; build notes per step and the live
checks still owed: `docs/tab_coordination_handoff.md`. Version 1 (the mailbox
alone): `docs/done/tab_messaging_mcp_plan.md`.

Code: `services::tabs_mcp` (`mcp/tabs_mcp.rs` and `mcp/tabs_mcp/*`),
`services::tab_helpers` (`mcp/tab_helpers.rs` and its folder), window half
`commands/tabs_mcp.rs`, phone route `mobile_control/host/board.rs`.

**Instructions vs skill.** The server's `instructions` hold only the rules that
must hold without a skill; the routine, limits and budgets are the
`<slug>-tabs` skill (`agent::lane_skills`, tests pin them to the lane's
constants). `docs/mcp_skill_split_plan.md` says why.

## Tools

Server `<slug>-tabs` on `/mcp/tabs` (`Caller::Tabs`); a CLI without a wired
form uses `tabtivity-mcp call tabs …`. Every schema is strict
(`additionalProperties:false`), every reply a normal result with `status`.

- `tabs_list {}` → `{status:"ok", notice, self:{handle,label,claims,claimNote?,helperOf?},
  tabs:[{handle,label,cli,claims,claimNote?,state?,activity?,helperOf?}],
  rounds:{used,max}}`. `state` is the sibling's hook-reported turn
  (`working|decision|done|idle`), `activity` its fresh own activity line; each
  is absent, never empty, when the host has no reading.
- `tabs_send {to, text, replyTo?}` → `{status:"queued", id}`. `to` is a handle,
  or `all` for a post every tab of the sender's class reads (`board`).
- `tabs_inbox {ack?}` → drops the acked ids, then `{status:"ok", notice,
  messages:[…≤10], unread}`. Reading does not consume; only `ack` does. A
  message is `{id, sentAt, from, text, board?, replyTo?}` with `from` of kind
  `tab` (handle, label), `user`, or `host`; a host event has structured fields
  and no `text`.
- `tabs_claim {paths, note?}` → `{status:"ok", notice, claims, conflicts:[{handle,
  label, paths, why:"claimed"|"changed"}]}`. Replaces the tab's whole claim.
- `tabs_files {}` → `{status:"ok", notice, self, tabs, overlaps:[{path,handles}],
  partial?}`: each tab's uncommitted files its conversation edited.
- `tabs_helper {task, cli?, model?, label?}` → `{status:"pending", id}`.

Refusals carry `category`: `invalid`, `too_large`, `not_found`, `self`,
`inbox_full`, `budget` (+ `retryAfterSecs`), `off`, `unavailable`, `limit`.
Replies that carry another tab's words (`tabs_list`, `tabs_claim`,
`tabs_files`, `tabs_inbox`) hold a fixed `notice` saying the text is
untrusted.

Limits (constants in `tabs_mcp.rs` and its folder): text 1–4,000 characters,
newlines and tabs only; per saved tab per hour 30 sends, 120 list + inbox
calls, 10 board posts, 60 claims, 30 `tabs_files`, 8 helper requests; a claim
holds 20 paths and a 200-character note and lasts 4 hours or until its tab
closes; `ack` 50 ids.

## Why it exists

Each agent tab runs in its own fence (private `/run`, `/tmp`, PID namespace,
abstract sockets), so a CLI's own peer messaging cannot reach a sibling, and
Claude's is Claude-only anyway. The lane adds **no data path the shared
project folder does not already give** same-project tabs; the security work
is keeping it exactly that narrow.

## Rules that hold it narrow

- **Identity is bound at spawn**: the cockpit lane's binding (state dir,
  scope, saved workspace tab id) plus a class. No tool takes a scope, project
  or tab id. Handles are an HMAC under a per-process key: stable for a saved
  tab while the app runs, meaningless after a restart. The window works in
  saved tab ids and never shows or stores handles.
- **`may_exchange`**: same state dir, same scope, same class. Classes are
  `locked:<project>` (the Local-models-only gate's stamp), `local` (the spawn
  got the `<scope>.local` home) and `cloud`; they never mix. Another project's,
  another class's and an unknown handle answer the same `not_found`, byte for
  byte. A helper reaches only its asker, and only its asker reaches it.
- **Out of the lane**: root console tabs and the Host session (cross-project
  authority, unfenced), Tabby (pinned tool set), box tabs, cut-network tabs
  (the relay refuses `/mcp/tabs`), remote, worker and VM tabs. A Linux
  container tab joins through its project's own socket (below). The window
  and a server daemon grant the lane (`Runtime::serves_tabs`); a desktop's
  Mobile host grants nothing, so every message is one a view can show.
- **Local models only** is checked four times (`local_models_only.md`): class
  at grant, the registry re-read on every call, the sender's class stored and
  filtered at read, and `purge_scope` when the switch flips. The re-read
  parses only the scope's own entry: another project's malformed entry leaves
  the lane working; the scope's own failing to parse, or a `projects.json`
  that is not a list, answers `unavailable` (fail closed).
- **`kind` is set by the entry point alone**: `tab` by `tabs_send`, `user` by
  the window's `tabs_mcp_post`, `host` by the app's own events. No argument
  names it.

## Peer text is never the user's

Message text reaches a recipient only as a tool result marked as written by
another agent tab. Tabtivity never types message text, a sender's label, a
claim note or anything else an agent chose into a prompt. What may reach a
prompt is `tabs_mcp::NOTICE`, one fixed host-built sentence asking the tab to
read its inbox. Four ways carry it:

- **Hook hint** (Claude, Codex, Copilot, Antigravity): `tabs_send` (a direct message or a board
  post) and a host event leave an empty `<live_dir>/<uid>.mail` marker, in the
  root and the project slice, at most once a minute per tab
  (`agent_turn::note_mail`; a message inside the gap leaves no new marker and
  loses nothing). The hook prints the notice beside the next prompt (a bare
  word on Claude and Codex, `additionalContext` on Copilot) and mid-turn after
  the next finished tool (`PostToolUse` as a JSON reply:
  `hookSpecificOutput.additionalContext` on Claude and Codex, flat
  `additionalContext` on Copilot; a bare word is not taken there). A
  subagent's own tool leaves the marker for the tab's agent. Antigravity's one
  `PreInvocation` hook covers both: the notice goes in as an injected system
  message before the next model call (of a new prompt or mid-turn). The hook removes
  the copy it sees; the host removes both when the tab reads its inbox
  (`agent_turn::clear_mail`). Scripts: the shared hook of
  `agent_session.rs` (Claude and Codex; sh and PowerShell twins print the same
  bytes), `copilot_session/turn.sh|ps1`, `antigravity_session/hook.sh|ps1`. Each CLI is switched on only where
  its probe passed (`docs/third_party_update_checklist.md` §1.7).
  OpenCode, Muse and the rest are not: they receive the notice only through
  idle delivery. A forged or deleted marker costs a spurious or missed hint,
  nothing more.
- **Deliver** (the cockpit's Messages fold): the user's click asks
  `tabs_mcp_deliver` for the notice and the tab's schedule target, and the
  window queues it through `queuePromptForTab`, the scheduler's idle gate
  (never `whileBusy`). Only for a live tab with an unread message it can
  read. It is the user's choice: never refused for a notice already out, and
  it resets the tab's rounds.
- **Idle wake** (per project, off by default, `tab_messages_wake` in
  `projects.json`, never mirrored into the tree): `TabMessagesHost` asks
  `tabs_mcp_wake_claim` on every `tabs-mcp-changed` and queues the notice for
  each target returned. The claim (`wake_claims_in`) re-reads the opt-in and
  the switch and admits 12 wakes per tab per hour. It covers a live tab (a
  closed one would never answer) with an unread, uncovered, **direct** `tab`
  message below 6 hops, from a non-helper; board posts, user posts and host
  events never claim a wake. Nothing is claimed while the scope is held.
  One notice at a time: a claimed wake, a Deliver or a user post leaves a
  notice out for the tab until it reads its inbox, and a respawn clears it.
- **Host delivery for helpers** (`tab_helpers`, below): the same notice,
  claimed by the host with the wake switch off too.

### Rounds and Stop

A message carries the `depth` of its sender. A tab's inbox read sets its depth
to the highest unread `tab` message depth + 1 (every unread message counts,
not only the ten returned), or to 0 when a `user` message to it was unread. A
message at depth 6 (`MAX_ROUNDS`) wakes no one, so a chain of agent replies
stops after six hops. A person's input resets the tab: typing into its PTY
(`noteInputFrom` → `tabs_mcp_human_input`, reported only while some project
opts in to the wake or a helper runs), Deliver, or a user post. **Stop**
(`tabs_mcp_hold`) holds every wake and helper delivery of the scope; messages
keep flowing. Typing into a tab, a user post or **Resume** ends it. The state
is in memory: a restart clears both.

## The user reads and writes

- **Messages fold** in the cockpit detail pane: every message the shown tab
  sent or received (sender or recipient, time, read state, full text) as
  plain React text under "written by agent tabs, not by you"; no links, no
  markdown. The tab hover card shows the unread count only.
- **Board** under the project's row in the Projects view
  (`cockpit/ProjectBoard.tsx`, `lib/cockpit/tabBoard.ts`): what each tab
  claims (warnings where two tabs claim or changed one path, from
  `tabs_mcp_changed`), one timeline of everything in time order (board posts,
  user posts, direct messages, host events; sender, recipient, read state),
  the composer to all tabs or one, **Clear** when the mailbox file is
  unreadable. The row shows `round n of 6` with **Stop** / **Resume** only
  while a chain runs or Stop is on.
- **The user's post** (`tabs_mcp_post`, `kind` user): to one live tab or the
  board, stored once per class with live members, all classes or none. It
  never reaches a helper. Every live recipient gets a notice left out as
  Deliver does; the text is never typed. It always gets through a full inbox
  (it drops the oldest unread `tab` message of that recipient, scope or
  process, then its own oldest; never a host event).
- All the user's commands are class `core`; a browser client is answered only
  where the process serves the lane (a server daemon), so a desktop's Mobile
  host browser gets an empty view and cannot touch the window's mailboxes. The
  stores watch a scope only while a visible pane asks (`PaneVisibleContext`)
  and refetch on `tabs-mcp-changed`.
- **Several pages, one daemon.** A wake and a Deliver notice are claimed once
  in the backend. A queued notice is a once-schedule, which only the
  timer-lease holder (or the daemon's scheduler) delivers. With no page open
  nothing wakes an idle tab.
- **Helpers on a server** are the daemon's (`server_bridge/helpers.rs`, user
  decision 2026-12-22), not a page's: it starts each live one as
  `Caller::System` in a tmux session of its own (`<slug>-<scope>--helper-<hex>`,
  whose pane ends with the CLI), runs the pass, types the notice through the
  scheduler's idle gate, queues the asker's as a once-schedule, and ends the
  session with the record. tmux because a CLI's terminal queries need an
  answer with nobody attached. Before its first hook record a CLI may sit on a
  trust or sign-in dialog, so the notice also waits while the screen shows a
  choice. A page joins the session like a second page of any tab; `pty_spawn`
  refuses a client that would start one. Leftovers of a crash are ended at the
  next start.
- **Phone**: a read-only Board sheet (`GET /projects/{id}/board`, project
  screen drawer; `mobile_control/host/board.rs`). The sidecar is another
  process than the window, so it reads the mailbox through
  `tabs_mcp::snapshot_in` (never the window's memory: no round counter, no
  Stop). Tabs cross as the phone's public ids, every text and path through
  `shell_mask`, a host event as its few known fields; claims of tabs the phone
  does not see are dropped. The phone cannot post.

## Awareness, claims, changed files

- `state` comes from `agent_turn::state_of(uid)`, `activity` from the tab's
  own `tab_set_activity` line when fresh (`awareness.rs`).
- Claims are courtesy data, never a lock. `tabs_claim` answers the overlap
  with siblings' claims (whole path components, a trailing `/` is a folder)
  and with the files their conversations changed; the earlier claimant gets a
  `claim_conflict` host event (a marker only, no wake). A claim goes when its
  saved tab closes (not on a respawn).
- `tabs_files` and the Board use `agent_changes::changed_paths` +
  `chat_uncommitted::probe`: a floor (shell edits are not attributed; a CLI
  whose edits are not read has no `changed` list). Each probe runs on its own
  thread, the call waits for what is left of 3 s, 10 s cache per tab, at most
  4 probes alive; a late one answers absent plus `partial`. 50 files per tab.

## State

`<state>/sessions/<project>/tab_messages.json` (`{v:1, messages, claims}`),
written only through `patch_private_json` with id-keyed ops, file first and
memory second: a failed write answers `unavailable` and changes nothing. An
unreadable file makes the scope `unavailable` (the window's **Clear** removes
it); it is never overwritten. The first use of a scope loads it.

Memory only: members, handles, budgets, notices out, depths, Stop. A restart
derives handles again and wakes nothing; a tab that comes up with unread mail
gets the hook marker.

Life: a read direct message 24 h; an unread one and a board post 7 days.
Caps: 20 unread per recipient (host events apart, at most 5, kept separate),
200 per scope, 2,000 per process, 50 board posts per scope and class. Acked
messages stay, marked read, so the user can read them; they make room first.
With nothing read to drop, a tab's message is refused (`inbox_full`), except
that a tab's board post may replace the oldest unread board post. A `user`
message and a host event are never dropped for a tab's. A respawn or
`--resume` of a saved tab keeps its handle, inbox and claim; a closed tab
stops being listed at its PTY exit.

## Helpers

`tabs_helper` asks the user for a helper: another agent CLI or model working
on one task in the project folder. Only a cloud-class tab asks, never a
helper.

- **Request and card.** A request is `pending` in `helpers.json` (same folder
  as the mailbox, fail closed, id-keyed patches); a card
  (`TabHelperRequestsHost`) shows each task as plain text with CLI and model
  editable, **Approve** / **Reject** each or all, **Later**. The model is
  re-checked at approval (`agent_defaults::check`; Codex against its catalog).
  Limits: 4 waiting + 4 running per asking tab, 6 running per project, 8
  requests per hour, labels 40 characters, 20 ended kept per tab. The
  per-project switch `tab_helpers_auto` (Manage CLIs, registry only, a JSON
  `true`; the in-folder `project.json` is never read) approves requests inside
  those limits without a card. Neither the user nor the host can tell a
  user-asked helper from an agent-initiated one, so the card stays the default.
- **A helper is never a tab.** Its record is in `helpers.json`, never
  `terminals.json`: no layout merge can close it, no tab count sees it. On
  approval the window mounts a hidden `TerminalView` (`TabHelperHost`) from the
  backend's `tabs_mcp_helper_launch`: the registry binary, `--session-id` for
  Claude and Gemini, the model args, the uid env, the project folder, PTY id
  `<scope>:h_<16 hex>`. Same fence, same permission mode its CLI has (Tabtivity
  adds no mode flag). Unmounting kills it. A record that is `pending` or
  `live` at the next process start reads as `ended`.
- **Identity.** `helper::binding_for_spawn` binds a spawn only when the record
  agrees on uid, PTY id, CLI, scope and cloud class; no saved tab holds that
  uid. A helper lists only its asker (`helperOf`), cannot post to the board,
  claim, ask for `tabs_files` or ask for a helper.
- **Delivery.** The asker's task is stored as a message once the helper has
  enrolled; it enrols within 120 s or the asker hears `failed`. The host's
  pass (`tabs_mcp_helper_tick`, after each `tabs-mcp-changed` and every 5 s
  while one lives) claims a notice for each side with a new message from the
  other, typed through the shared idle gate (`lib/agents/idleDelivery.ts`)
  into the helper's pane or the asker's tab. No person asked for it: rounds
  keep counting and Stop holds it. When the helper's turn ends the asker gets
  a `done` host event, or `failed` when it never enrolled; a helper whose
  process is gone ends quietly.
- **Display as subagents.** Each live or ended helper is an `agent` entry
  (`helper`, `background`, `running`) in the asking tab's transcript reading
  (`tab_helpers/transcript.rs`), so the Reader dock, the Subagents list and the
  phone's lists show it where that CLI's own subagents show. Opening one reads
  its own CLI's conversation, resolved among that tab's helpers only. With it
  open the Reader's message box writes into the helper's own session, **Stop**
  stops its turn, **Terminal** shows its screen in a window (sign-in,
  permission questions), **End** closes it. The phone reads it and takes no
  words for it. Closing the asker ends its helpers.
- **Decision mark.** A helper whose turn the hook records as `decision` (a
  permission or a question that needs the user) is `waiting`: its dock pill
  and Subagents row take the needs-you mark, the asking tab's tab-bar mark and
  the cockpit roster and badge say a helper waits (`tabHelper.waitingTab`),
  and the phone row says so (display only; the answer is typed in the helper's
  Terminal). The backend reads `agent_turn::state_of(helper uid)`
  (`tab_helpers::waits_on_user`); `TranscriptEntry.decision` and the version
  digest carry it, and `stores/tabHelpers` refetches on the `agent-turn` event
  of a live helper's PTY, with no timer. It is a display merge only: it never
  enters `attentionByTab`, which action paths consume (a digit answer would be
  typed into the asker's PTY). No reading, no mark. CLIs that report
  `decision` to the turn record: Claude, Codex (once its hooks are trusted),
  Copilot, Antigravity (status line), OpenCode (plugin). Muse, Gemini, Qwen,
  Cursor and custom commands report no decision; their helper waits unmarked.
  Popout windows' tab strips and the hover card do not show the helper mark.

## Container tabs (Linux)

An agent tab of a local project that runs in its session container
(`docs/context/docker_containers.md`) is in the lane over a Unix socket
(`local_lane::tabs_socket`):

- **Route.** One socket per project, `<state>/local-lane/tabs/<hash>/tabs.sock`
  (folder 0700, socket 0600, served by the window), the folder bound
  **read-only** into the container at `/run/<slug>-tabs`. The mount is kept out
  of the spec fingerprint: an existing container is never recreated for it,
  and one created without it (by the Mobile host, or before this window ran)
  keeps its tabs out. `Target::Tabs` forwards `/mcp/tabs` and nothing else
  (`policy::TABS_ONLY`; the cut-network fences' `MCP_ALLOWED` still refuses
  it) after `root_mcp::container_socket_admits`: a live Tabs session bound to
  this project and state dir, cloud class, not revived. Any other token gets
  one fixed 401 ("This token does not open this socket.") and nothing goes
  upstream.
- **Grant.** `grant_container_route`, called by `sandbox::wrap_pty_options_docker`
  after its refusals and once the container is up for that spawn, never from
  `grant_lanes`: a refused spawn gets no token, socket or seat. Only a Linux
  sandbox spawn of a registered local project whose own spec has the container
  enabled and the network not `none`; not a VM, remote, worker, box, root,
  assistant, Local-models-only, locked or local-model spawn. The container must
  carry this window's mount (`docker inspect`, 15 s bound) and `curl` (one
  bounded `exec`, cached per container id when definite); any miss grants
  nothing. The tab holds `<UPPER>_TABS_MCP_TOKEN` and `<UPPER>_TABS_MCP_SOCKET`
  and uses `<slug>-mcp call tabs …` (`scripts/tabtivity-mcp.sh`, which sends the
  token to `curl --unix-socket` only for the one fixed socket path). The hint
  scripts of the CLIs in `agent_hint` add a sentence naming it; the Claude and
  Codex hook scripts do not.
- **Identity** inside a container is the token alone: tabs of one container
  can read each other's environment, so one can pose as a sibling of the same
  project and class, never another project or class. Accepted in the plan.
- **Life.** The socket goes with the project's container and at quit; stale
  ones of a crashed run are removed at the first `ensure`. A request with two
  `Authorization` or `Host` headers is refused. A hosted server and rootless
  Podman never get the route (the window serves it).
- **Never run in a container.** The host half ran (real script, real `curl`,
  real socket); the mount, connecting through a read-only bind mount, the
  readiness probe against a real engine and every in-container call were not.
  The live checks are in `todo/group-s-agents.md`.

## Cross-OS

Loopback HTTP plus the env pair, so the Linux fence, macOS Seatbelt and
Windows behave alike; the hook scripts have PowerShell twins. On Windows
isolation is the token alone (every process a tab starts holds its tokens).
Cut network, and so the cut-tab exclusion, and container tabs exist on Linux
only.
