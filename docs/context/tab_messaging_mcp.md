# Tab messaging MCP

Agent tabs of one local project leave each other short plain-text messages
through a mailbox Tabtivity routes outside their fences. Plan and the user's
decisions: `docs/done/tab_messaging_mcp_plan.md`; build notes:
`docs/done/tab_messaging_mcp_handoff.md`.

Tools on `/mcp/tabs` (`Caller::Tabs`, server `<slug>-tabs`,
`services::tabs_mcp`; `tabtivity-mcp call tabs …` for CLIs without a wired
form):

- `tabs_list {}` → `{status:"ok", self:{handle,label}, tabs:[{handle,label,cli}]}`.
- `tabs_send {to, text, replyTo?}` → `{status:"queued", id}`. One recipient.
- `tabs_inbox {ack?}` → drops the acked ids, then `{status:"ok", notice,
  messages:[…≤10], unread}`. Reading does not consume; only `ack` does.

Refusals are normal results with a `category`: `invalid`, `too_large`,
`not_found`, `self`, `inbox_full`, `budget` (+ `retryAfterSecs`), `off`,
`unavailable`. Budget per saved tab per hour: 30 sends, 120 list + inbox
calls.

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
  tab while the app runs, meaningless after a restart. The window never shows
  or stores them; it works in saved tab ids.
- **`may_exchange`**: same state dir, same scope, same class. Classes are
  `locked:<project>` (the Local-models-only gate's stamp), `local` (the spawn
  got the `<scope>.local` home) and `cloud`; they never mix, in locked and
  unlocked projects alike. Another project's, another class's and an unknown
  handle answer the same `not_found`, byte for byte.
- **Out of the lane**: root console tabs and the Host session (cross-project
  authority, unfenced), Tabby (pinned tool set), box tabs (a box's view moves
  with its membership), cut-network tabs (the relay refuses `/mcp/tabs`),
  remote, worker and VM tabs (another host or folder; a Linux container
  tab joins through its project's own socket, below). The Mobile
  host and a server daemon grant nothing (`Runtime::serves_tabs` is the
  window), so every message is one the window can show.
- **Local models only** is checked four times (`local_models_only.md`):
  class at grant, the registry re-read on every call, the sender's class
  stored and filtered at read, and `purge_scope` when the switch flips. The
  re-read parses only the scope's own entry: another project's malformed
  entry leaves the lane working; the scope's own failing to parse, or a
  `projects.json` that is not a list, answers `unavailable` (fail closed).

## Peer text is never the user's

Message text reaches a recipient only as a tool result marked as written by
another agent tab. Tabtivity never types message text, a sender's label or
anything else an agent chose into a prompt. What may reach a prompt is
`tabs_mcp::NOTICE`, one fixed host-built sentence asking the tab to read its
inbox:

- **Hook hint** (Claude, Codex and Copilot; each CLI only where its probe
  passed, `docs/third_party_update_checklist.md` §1.7): `tabs_send` leaves an
  empty `<live_dir>/<uid>.mail` marker, in the root and the project slice, at
  most once a minute per tab (`agent_turn::note_mail`). The hook prints the
  notice beside the next prompt (a bare word on Claude and Codex, Copilot's
  `additionalContext`) and, mid-turn, after the next finished tool (a JSON
  reply: `hookSpecificOutput.additionalContext` on Claude and Codex, a flat
  `additionalContext` on Copilot; a bare word is not taken there); a
  subagent's own tool leaves the marker for the tab's agent. It removes the
  copy it sees, and the host removes both when the tab reads its inbox
  (`agent_turn::clear_mail`). The shared script serves Claude and Codex
  (`agent_session.rs`, sh and PowerShell twins print the same bytes), Copilot
  has its own (`copilot_session/turn.sh`, `.ps1`). A printed hint never keeps a
  tab from being woken (the wake reads messages, not the marker). Antigravity,
  OpenCode, Muse and the rest are unprobed and keep idle delivery. A forged or
  deleted marker costs a spurious or missed hint, nothing more.
- **Deliver** (the cockpit's Messages fold): the user's click asks
  `tabs_mcp_deliver` for the notice and the tab's schedule target, and the
  window queues it through `queuePromptForTab` — the scheduler's idle gate,
  never `whileBusy`. Only for an open tab with an unread message it can read
  (its class). It is the user's choice, so it is never refused for a notice
  already out; it leaves one out itself, so no wake doubles it.
- **Idle wake** (per project, off by default, `tab_messages_wake` in
  `projects.json`, never mirrored into the tree): `TabMessagesHost` asks
  `tabs_mcp_wake_claim` on every `tabs-mcp-changed` and queues the notice for
  each target it returns. The claim lives on the host (`wake_claims_in`): it
  re-reads the opt-in and the switch, allows six wakes per tab per hour, and
  skips tabs that are not live (closed, or a spawn that failed before its
  PTY exit swept it: a notice for them would wait for a tab that may not
  return). It counts only messages the tab can read (its class) that no wake
  or inbox read has covered.
  - **One notice at a time.** A claimed wake (or a Deliver) leaves a notice
    out for the tab until it next reads its inbox; messages arriving
    meanwhile wait for that read, so a busy tab never collects a queue of
    notices. A respawn clears it, so a lost notice cannot leave a tab
    unwakeable for good.
  - **No wake from a woken turn.** A tab that reads its inbox while a wake's
    notice is out is in a woken turn until the user types into it (the
    window reports a person's input through `noteInputFrom` →
    `tabs_mcp_human_input`, throttled, only while a project opts in) or
    presses Deliver for it. What it sends in a woken turn is delivered but
    wakes no one, so two opted-in tabs cannot keep waking each other; a chain
    the user started runs one hop. The turn is approximated at the inbox read,
    so an error suppresses a wake (the hint and Deliver remain), never adds
    one.

## The user reads everything

The cockpit detail pane's Messages fold lists every message the shown tab
sent or received (sender or recipient, time, read state, full text) as plain
React text under "written by agent tabs, not by you"; no links, no markdown.
The tab hover card shows only the unread count. Both list through
`stores/tabMessages`, which watches a scope only while a visible pane asks
(`PaneVisibleContext`) and refetches on `tabs-mcp-changed`. All window
commands are `client`; nothing crosses `mobile_control`, and the phone has no
view of the lane.

## State

Version 2 (`docs/tab_coordination_plan.md`, `docs/tab_coordination_handoff.md`)
keeps messages and claims on disk: `<state>/sessions/<project>/tab_messages.json`
(`{v, messages, claims}`), written only through `patch_private_json` with
id-keyed ops, file first and memory second. An unreadable file makes the scope
`unavailable` (the window's Clear removes it); it is never overwritten.
Members, handles, budgets, wake notices and Stop stay in memory (handles are
derived again after a restart; a restart wakes nothing). Life: a read direct
message 24 h, an unread one and a board post 7 days; 20 unread per recipient
(host events apart, at most 5), 200 per scope, 2,000 per process, 50 board
posts per scope and class. A respawn or `--resume` of a saved tab keeps its
handle, inbox and claim; a closed tab stops being listed at its PTY exit and
its claim goes at the next sweep. Acked messages stay, marked read, so the
user can still read them; they make room first when a cap is hit. The caps
are for agents: with nothing read to drop, a tab's message is refused
(`inbox_full`), except that a tab's board post may replace the oldest unread
board post of a tab; a `user` message and a host event are never dropped for a
tab's, and the user's own post always gets through (it drops the oldest unread
`tab` message of that recipient, scope or process, then its own oldest). A post
to several classes is stored for all of them or none. A read counts every
unread `tab` message it covers (not only the ten returned) toward the tab's
depth. `files::changed` runs a probe on a thread of its own, waits only for
what is left of the call's 3 s, lets at most 4 run at once and answers absent
plus `partial` while one is alive; `tabs_list`, `tabs_claim` and `tabs_files`
replies carry a fixed `notice` saying their text is untrusted.

Version 2 tools besides the three above: `tabs_claim {paths, note?}` and
`tabs_files {}`; `tabs_list` rows add `state`, `activity` and `claims`
(courtesy data, never a lock), `tabs_send` takes `to: "all"` (the board of the
sender's class), and every message carries `kind` (`tab`, `user`, `host`) set
by the entry point alone. A chain of tab messages stops after six hops
(`depth`; a person's message resets it, Stop holds all automatic turns).

## Container tabs (Linux)

An agent tab of a local project that runs in its session container
(`docs/context/docker_containers.md`) is in the lane too, over a Unix socket
instead of the loopback port its network does not have
(`local_lane::tabs_socket`, plan step 10):

- **Route.** One socket per project, `<state>/local-lane/tabs/<hash>/tabs.sock`
  (folder 0700, socket 0600, served by the window), the folder bound **read-only**
  into that project's container at `/run/<slug>-tabs` (a socket in a read-only
  mount still takes connections; the container can neither unlink nor replace
  it). The mount is kept out of the spec fingerprint, like the git-guard
  mounts: an existing container is never recreated for it, and one created
  without it (by the Mobile host, or before this window ran) keeps its tabs
  out. Its `Target::Tabs` forwards `/mcp/tabs` and nothing else
  (`policy::TABS_ONLY`, never the cut-network fences' `MCP_ALLOWED`, which
  still refuse `/mcp/tabs`) after `root_mcp::container_socket_admits`: a live
  Tabs session bound to this project and this state dir, cloud class, not
  revived. A token that fails (unknown, ended, another project's, another
  class's, another lane's) gets one fixed 401 and nothing goes upstream.
- **Grant.** `grant_container_route`, called by `sandbox::wrap_pty_options_docker`
  **after** its refusals (share gate, Local-models-only, API key) and after the
  container is up for that very spawn, never from `grant_lanes` (which runs
  before them): a refused spawn gets no token, socket or seat, and the grant
  never builds or starts a container. Separate from `project_lanes` (which still
  excludes `opts.sandbox`, so a container tab gets no print, markup, git,
  schedule, help or cockpit lane): only a Linux sandbox spawn of a registered
  local project whose own `projects.json` spec has the container enabled and
  the network not `none`; not a VM, remote, worker, box, root, assistant,
  Local-models-only or locked spawn, and not a local-model one by any mark
  (`agent_api_keys::is_local_model`, a model server of the machine, the
  renderer's flag). The container must carry **this window's** mount (source =
  this state dir's folder for the project, read-only; `docker inspect --type
  container`, bounded to 15 s) and `curl` (one bounded `exec`, kept per container
  id only when definite); any miss grants nothing. The tab holds
  `TABS_MCP_TOKEN`, the URL (unused inside) and `TABS_MCP_SOCKET`; there is no
  native MCP wiring in a container, so it uses `<slug>-mcp call tabs …`
  (`scripts/tabtivity-mcp.sh`, which sends the token to `curl --unix-socket`
  only for the one fixed path `/run/<slug>-tabs/tabs.sock`). The hint scripts of
  the CLIs in `agent_hint` add one sentence when that variable is set.
- **Identity** inside a container is the token alone: tabs of one container
  can read each other's environment, so one can pose as a sibling of the same
  project and class, never another project or class.
- **Life.** The socket goes with the project's container (`down_for_project`,
  `down_all`) and the quit (`local_lane::stop_for_exit`, after which no socket is
  started); stale ones of a crashed run are removed at the first `ensure`. A
  request naming two `Authorization` or `Host` headers is refused.

## Cross-OS

Loopback HTTP plus the env pair, so the Linux fence, macOS Seatbelt and
Windows behave alike; the hook hint has its PowerShell twin. On Windows
isolation is the token alone (every process a tab starts holds its tokens).
Cut network, and so the cut-tab exclusion, exists on Linux only.
