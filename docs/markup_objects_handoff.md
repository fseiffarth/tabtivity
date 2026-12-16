# Markup objects — implementer handoff

Plan: `docs/markup_objects_plan.md`. One section per implementer.

## R1

Branch `markup-objects-r1` (from `markup-objects` at c745d200f).

### Commits

- `69b7f06e5` — the backend: `services/markups.rs` (the object store),
  `commands/markups.rs` (the five commands), Submit recording + undo by the
  round's owner (`commands/pdf_markup.rs`), the MCP lane on objects
  (`services/mcp/markup_mcp.rs`, `commands/markup_mcp.rs`), the admin
  protocol re-keyed, thin adapters in `host.rs`, the plan's contract notes,
  `docs/context/markup_objects.md` (new), `docs/context/markup_mcp.md`
  (rewritten), file map rows.
- the commit holding this file.

One code commit, not five: removing the tick store and re-keying the asks
touches the same files as the Submit and the commands (`markup.rs`'s new
`handle` argument reaches `pdf_markup.rs`, `remarks.rs`, `host.rs`), so no
earlier cut compiled on its own.

### What is where

- `services/markups.rs` — the object (§1), `index.json` for creation, page
  CAS `save`, `ensure`, `record_round`, `record_legacy_submit`,
  `set_round_state`, `add_ticks`, `finish`, `end_if_empty`, `round_by_undo`,
  `summary`, `client_view` (strips `owner`), `identity` (outbox copy →
  project file), change hook. 14 unit tests.
- `services/mobile_control/markup.rs` — `Serialize` on `Mark` and friends;
  `check_page` extracted from `validate_body`; `Submitted.listing` (the
  prompt's mark lines); `Prompt.markup` + `handle_line` (the prompt's second
  line names `mk-…`, file, round, `markup_read`); `submit_local_with_undo`
  takes `handle`.
- `commands/markups.rs` — `markups_list|read|save|finish|round_state`,
  registered, `command_class` rows (`Core`), `core_dispatch` rows,
  `CONVERTED_COMMAND_FILES`, `commandClasses.ts` regenerated.
- `commands/pdf_markup.rs` — `submit_recorded`: `ensure` → bake with the
  handle → `record_round` (with `markup.change`) or `record_legacy_submit`
  (no `markup`) → `note_markup(project, target, id)`. Undo commands look the
  undo id up (`round_owner`) and set the round `undone` after a done undo.
- `services/mcp/markup_mcp.rs` — rewritten: five tools, `resolve_markup`,
  asks keyed by `(project, markup)` with asker, ticks into the object, read
  budget, `INSTRUCTIONS`. 18 tests.
- `commands/markup_mcp.rs` — rewritten: markup-keyed commands, peer merge
  kept, `Undelivered` kept, `admin_markup` re-keyed, tab-scoped adapters.
  3 tests (two of them two-process).
- `commands/root_mcp.rs` — the Mobile host's `markup_mcp_changes` also hooks
  `markups` (→ `Notice::Markup`).

### Choices and gotchas

- `patch_json` holds one non-reentrant process lock: never call a store
  function from inside a `patch_object` closure. `end_if_empty` reads with
  `get` first for that reason.
- Marks compare as `Mark`, not JSON: a view's `1` is the bake's `1.0`
  (`record_legacy_submit` removing sent marks from the unsent side).
- A message draft alone keeps an object open (`is_empty` +
  `message.is_empty()`).
- An ask closing ends an empty markup only when this process holds no other
  ask on it; an answered ask never ends it.
- A failed bake ends an object the Submit just made (if still empty and
  unasked). A failed round record leaves the Submit standing with `markup`
  absent from the answer.
- A Submit with no valid `round` gets a backend-minted round id (`d…`), so
  the round is still recorded.
- In lib tests `storage::state_dir()` is the real one: every store call in
  tests takes an explicit temp state dir. `tab_ticks` takes the host's
  `state.config.state_dir` for that reason.

### Adapters left for R2

All in `services/mobile_control/host.rs`, each marked `// R1 adapter`:

1. `markup_held_here(state_dir, request, tab)` — now takes the state dir;
   reads `commands::markup_mcp::tab_asks(None, project, target, None)` and
   `tab_ticks(state_dir, project, target, None)`.
2. `markup_here` `MarkupQuestions` — `tab_asks(None, …, path)` and
   `tab_ticks(state.config.state_dir, …, path)` in place of the removed
   `markup_mcp_list` / `markup_mcp_ticks`.
3. `markup_here` `MarkupAnswer` / reopen / `MarkupDismiss` —
   `answer_with(None, project, ask_id, answers)`, `reopen_with(None, …)`,
   `dismiss_with(None, …)` (no target any more; any tab's ask on the project
   can be answered by id — the tab check stays in `markup_tab`).
4. `valid_tick` still uses `markup_mcp::MAX_PAGE` / `MAX_MARK` (unchanged).
5. `host/tests.rs`: the two markup tests open asks with the new
   `test_open_ask(tab, project, target, state_dir, root, file, questions)`
   and put ticks into an object through `markups::record_legacy_submit` +
   `add_ticks`.

The phone Submit (`POST …/markup`, §2.3) is untouched: it still calls
`submit_local` (handle `None`, no round recorded). Wiring it to
`markups::ensure` / `record_round` like `submit_recorded` is R2's.

### For D1 (desktop TS)

The backend no longer accepts the old payloads: `markup_mcp_list` needs
`{ projectId, markupId }`; `markup_mcp_ticks` is gone (ticks are in the
object, `markups_read`); answer/reopen/dismiss take no `scheduleTargetId`
(extra keys are ignored), and the answer's `scheduleTargetId` names the tab
to queue for. The window's phone bridge (`MobileBridgeHost.tsx`
`markupQuestionsFor` / `answerMarkupFromPhone` / `dismissMarkupFromPhone`)
still sends the old shapes and will get errors / no asks until it is moved
— to the new commands, or to per-tab reads like `tab_asks`. `pdf_markup_submit`
takes `markup` and `target`; its answer carries `markup: { id, rev, saved }`.

### Contract changes (written into plan §2.3 / §2.4, flagged there)

- `pdf_markup_submit` gains `target`; answer `markup` present whenever
  recorded; backend-minted round id when the view sent none.
- `markups_save` answers `id: ""`, `ended: true` when a first write had
  nothing to keep; `markups_read` with neither `path` nor `id` →
  `invalid_markup`; a done undo sets its round `undone` itself.
- `markup_list` names a round's tab "this tab" / "another tab" / "no tab"
  (no tab-label store in the backend).
- No `out → done` on session death (views set it).
- `AdminRequest::MarkupList.markup_id` optional; `MarkupAnswered` carries
  `target`; `Tick.by` = schedule target id (not for the phone).

### Gates

`scripts/gates.sh` (selected by the diff) on the tree of `69b7f06e5`: all
passed — brand, whitespace, `npm run lint`, the three clippy variants at
`-D warnings`, `npm run build`, vitest (changed), `cargo test -p tabtivity
-p app-serverd`, the daemon build (`--no-default-features --lib --test
server_secrets`). The touched modules alone: 365 tests (`services::markups`
14, `services::mcp::markup_mcp` 18, `commands::markup_mcp` 3,
`commands::markups` 3, `commands::pdf_markup` 16, plus `mobile_control::markup`,
`core_dispatch`, `command_class`, `root_mcp` and the two host markup tests).
`scripts/privacy-check.sh` passed.

`npm run backend:stale` not run (the main session's job; this is a
worktree). Not run live.

### Flagged for user

- Round state `out → done` is not set by the backend when a tab dies; a view
  must set it (`markups_round_state`). Until D1/P1 do, rounds stay `out` and
  objects with only rounds never end on their own (Finish still works).
- Ask-close ending sees only the process's own asks (window vs Mobile host).
- `markup_list` cannot name the tab a round went to by its label.
- Between this merge and D1's, the desktop markup questions/ticks UI and the
  window's phone bridge use the old command payloads and show nothing.
