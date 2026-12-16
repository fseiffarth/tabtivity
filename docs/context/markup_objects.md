# Markup objects

One project-wide object per marked file (`services::markups`, plan
`docs/markup_objects_plan.md`): its unsent and sent marks, the rounds that
went to agent tabs, the agents' ticks and the message draft. Every view
(desktop viewer, phone, browser client) and every agent tab of the project
(the markup MCP, `docs/context/markup_mcp.md`) reads the same object.

## Where and how it is stored

- `<state_dir>/sessions/<project key>/markups/<handle>.json`, owner-only
  (`storage::patch_private_json`): it names project paths. Never in the
  project folder — anything there is attacker-controlled.
- Handle `mk-` + 8 lowercase hex. `index.json` beside the objects maps the
  file's identity (`files:<rel>` / `outbox:<leaf>`) to its handle; creating
  an object goes through it, so two processes never make two objects for
  one file. An outbox copy of a project file (`tabtivity-send` recorded its
  source) is that file's object (`markups::identity`).
- Every write is one `patch_private_json` on the object's own file: a failed
  patch writes nothing, an unreadable file is an error and is never written
  over. `patch_json` holds one non-reentrant process lock: patches never nest.
- Bounds: 8 MiB serialised (`invalid_markup`), 200 open objects per project
  (`markups_full`), 12 rounds (the oldest not out go first), 5 000 ticks.
  Marks are stored as the views send them (unknown fields survive) but each
  must parse as a `markup::Mark` and its page pass `markup::check_page`; the
  sent side may hold 4× the unsent limits.

## Writes: page-level compare-and-swap

A view sends only what it changed, with the revision it last saw (`base`). A
page (unsent or sent) is taken when its own `rev ≤ base`, so two views
marking different pages never conflict; a stale page rejects the whole save
`conflict` and the view re-reads, rebases and saves again. The message,
log and counters carry their own revs the same way.

## Life

- Made by a view's first save, a Submit, or `markup_ask` on a file with no
  object (held open by the ask).
- Ends on **Finish** (`markups_finish`), or when it holds nothing — no mark
  on either side, no round out, no message draft — and no ask is open in
  this process (`end_if_empty`, called after a save, a round's settling, a
  dismissed or withdrawn ask, a swept session).
- An ended object stays as a tombstone (`ended: true`) for 10 minutes so a
  late writer gets `markup_not_found` rather than recreating it; `list`
  removes it after that. A stale index entry pointing at a tombstone is
  filed out by the next `ensure`.

## Rounds and undo

A desktop Submit (`commands/pdf_markup.rs` `submit_recorded`) makes the
object first so the prompt names its handle, bakes, then records the round
— `listing` (the prompt's mark lines, for `markup_read`), `marked`, `mode`,
`undo`, `target` and, for an `apply` round, the server-only `owner` its
snapshot was taken under — with the view's layer change in one write. A view
that sends no change (an old bundle) has the request's pages moved to the
sent side instead (`record_legacy_submit`). Undo looks the undo id up among
the project's rounds (`round_by_undo`) and calls `markup_rounds` with that
owner, so any view of the project undoes a round; success sets it `undone`.
`client_view` strips `owner` from everything a client reads.

## Events

The service rings one change hook per accepted write, with the project id.
The window emits `markups-changed { projectId }`
(`commands::markup_mcp::install_change_hook`); the Mobile host sends
`Notice::Markup`, which pokes the window (`commands::root_mcp`
`markup_mcp_changes`). No content rides the event; views re-read.

## Known limits

- Rounds do not go `out → done` on session death; a view sets `done` when it
  sees the target tab finish its turn (`markups_round_state`).
- Asks live in the memory of the process that spawned the asking tab. An
  empty object ends on ask-close only when this process holds no other ask;
  the other process's asks are not seen there.
- The phone routes still read per tab (`commands::markup_mcp` `tab_asks` /
  `tab_ticks`, plan decision 13) until the phone moves to the object.
