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

## D1

Branch `markup-objects-d1` (from `markup-objects`). Never run live.

### Commits

| sha | What |
|---|---|
| `96340d7bf` | Another session's uncommitted work, carried byte for byte: `markupHostTab.ts` (the hosting agent tab as the default target), its hunks in `usePdfMarkup.ts` / `TerminalReaderView.tsx` / `PdfMarkupCore.test.ts`, one file-map row. Those lines are unchanged since. |
| `ab6fcf9f6` | §3 shared core: `mobile-web/src/markup/{object,wire,sync}.ts` (new), `store.ts` additions; `src/__tests__/mobile/MarkupObjectCore.test.ts` (35 tests). |
| `b7c060676` | §4 desktop, §7 desktop adoption, §8 desktop docs/strings/tags, test rewrites; small core additions (below). |

### Shared core API (for P1)

All in `mobile-web/src/markup/`, host-agnostic, documented in each file's
header.

- `object.ts` — types (`MarkupObject<F>`, `MarkupSummary<F>`, `MarkupChange`,
  `MarkupRound`, `MarkupTickRecord`, `MarkupSaved`), and
  `interface MarkupTransport<S, F, L> { list; read(source); save(source, base,
  change); finish(id); roundState(id, round, state) }` — the phone implements
  it over `/api/v1/projects/{p}/markups…` with `S` = its `files:<token>` /
  `outbox:<leaf>` source. Also `isConflict`, `markupCallCode`,
  `markupAttention` / `needsYou` / `sortMarkups` / `newestRound` (the list's
  order and accent), `landing(layer, asks, ticks, remembered?)` (§6.3 page to
  open on) with `rememberPage` / `rememberedPage`, `viewRounds(rounds, carry,
  liveId?)` (the pill's live round + `PastRound[]` with each round's Undo) and
  the device-local carry (`roundCarry` / `rememberCarry`, see Choices).
- `wire.ts` — `encodeChange(before, after)` (pages changed by identity; the
  sent side brings `sentRounds` + whole `log`), `decodeObject` (→
  `DecodedMarkup` with `layer`, `message`, `rounds`, `ticks`, per-piece revs),
  `rebaseLayer` / `rebaseMessage` / `foreignPieces` (used by `sync.ts`).
- `sync.ts` — `createMarkupSync(transport, source, { view, onState,
  onForeign, onStatus, maxRebases })` → `{ load, current, save(draft), flush,
  adopt(rev?), acknowledge(draft, saved), busy, unsaved, replay, retry,
  dispose }`. One write in flight; drafts coalesce; `conflict` → re-read →
  rebase onto theirs (never drops ink) → write again; a foreign change calls
  `onForeign(layer, message, state)` — show it and clear local undo; an
  ended object calls `onState(null, "ended")`. `draft.stamp: true` writes a
  new fingerprint alone (a Reload under the marks).
- `store.ts` — `loadUndo` / `saveUndo` / `clearUndo` (undo steps per
  `markup:<id>`, only for the matching rev), `pendingKey` / `loadPending` /
  `savePending` / `clearPending` (the phone's unsent change across reloads),
  `adoptLegacyLayer(key, sync, extra)` (§7: writes the old IndexedDB record
  through the queue, deletes it only once written; `"kept"` when storage is
  unreadable).

Sketch for `MarkupView`:

```ts
const sync = createMarkupSync(phoneTransport(projectId), source, {
  view: () => ({ layer: layerRef.current, message: messageRef.current }),
  onState: (state) => setObject(state),
  onForeign: (layer, message) => { replaceLayer(layer, message); clearHistory(); note("changed elsewhere"); },
  onStatus: (status) => setSaving(status),
});
await sync.load(); await adoptLegacyLayer(layerKey(...), sync, { kind });
// each change: sync.save({ layer, message, fingerprint, kind });
// on the list's changed event (shown only): sync.adopt();
```

### Choices

- Round "joined" carry (a Submit while the round before was out carries its
  Undo on): not in the object (no contract change). Kept per device in
  `localStorage` (`roundCarry`); another device shows each round's own Undo.
  `undo: null` in a carry = the new round had no snapshot, the undo is given up.
- Round states: the view sets a round `done` on its tab's finish edge (beside
  `pdf_markup_undo_settle`, once per finish, never for a round restored as
  finished); `undone` is the backend's own, after a successful Undo.
- A pane opened again restores the live round from the object (pill `sent`
  or `finished`, without settling its undo again or rebuilding sources).
- Mark up mode is left when the object ends by itself (approval of its last
  marks, Finish elsewhere), not when the reader's own eraser / Clear empties
  it (they go on marking; the next mark starts a new object).
- Asks: listed per markup only while marking (`markup_mcp_list {projectId,
  markupId}`); the Mark up button's dot reads the project list's
  `asks`/`ticked` instead. An answer is queued for the answer's
  `scheduleTargetId` and continues the round with that tab.
- Cockpit: the "markup" group lists `MarkupRef`s (all open markups, those that
  need the reader first and counted, the others folded). Go to tab / Finish
  are inline row buttons, not a floating menu (no new floating surface).
- File marker: visual only (pen, accent when it needs the reader); opening
  into Mark up is via the list and the prompt strip's ↩.

### Contract changes (flagged)

- **`pdf_markup_submit` takes `target: <scheduleTargetId>`** (plan §2.3, text
  added): the window queues the prompt itself, so the backend learns the
  round's tab from the request. R1 must accept and record it.
- `sync.ts` treats a `save` answer without `{ id, rev }` as a failed write
  (`invalid_answer`) — no contract change, a guard for older backends.

### Left for P1 / R2

- P1: `MarkupView.tsx` still uses `loadLayer` / `saveLayer` (kept intact in
  `store.ts`); move it onto `createMarkupSync` + `adoptLegacyLayer`, then the
  phone's `adoptFrom` path can go. Phone strings / pills / help are P1's.
- Done here at the coordinator's ask: `MobileBridgeHost.tsx`
  (`markupQuestionsFor`, `answerMarkupFromPhone`, `dismissMarkupFromPhone`)
  and `AgentTabStopHost.tsx` are on the new shapes — a tab's asks / ticks are
  read off the project's markups (`listTabMarkupAsks` / `listTabMarkupTicks`
  in `markupQuestions.ts`: asks whose `asker` is the tab, ticks whose `by` is
  the tab); answer / reopen / dismiss go by `askId`, the prompt is queued for
  the answer's `scheduleTargetId`. The old tab-scoped calls are deleted.

### Gotchas

- `usePdfMarkup`'s object is read only when the pane is visible and a project
  is set; asks need the object (`markupId`), so a file with no marks lists no
  asks (an agent's ask on a file without marks creates its object, R1 §1.1).
- `markups-changed` has two listeners in a view (the hook and the list
  store); tests that mock `listen` with one handler per event lose one.
  `src/__tests__/helpers/markupsFake.ts` is an in-memory `markups_*` backend
  with the CAS, a legacy/`saveLayer` bridge for old tests and
  `submitted(args, answer)` to record a Submit's round.
- The `embed/pdf/PdfMarkup{…}` file-map row is the carried one and still
  mentions claims / IndexedDB / `markupLinks`; a new row under it says what
  supersedes them (the carried text was not to change).
- Translations: removed keys were removed from every language; the new keys
  are in all five (the i18n test needs every language to hold every key).

### Gates

`scripts/gates.sh` (selected by the diff) on the desktop commit's tree: all
pass — brand, whitespace, lint (0 errors; no new warnings in the touched
files), the three clippy runs, build (the type-check, desktop + mobile + web),
vitest `--changed` (1091 files, 11194 tests), `cargo test` and the daemon's
build. Test files: 1442 at the base, 1444 now (`MarkupObjectCore.test.ts`,
`CockpitMarkups.test.ts`; the claim tests went, rewritten in place). One
earlier run failed `sysstat::tests::relaxed_lookup_reuses_an_entry_the_default_would_recompute`;
it passes alone and on the next run (load flake, no Rust touched here).

### Flagged for user

- Untested id `desktop.markup.list` already existed (the marks list); the
  Markups group uses `desktop.markup.markups` instead.
- Contract addition `target` on `pdf_markup_submit` (above).
- Mode-leaving rule: own eraser / Clear emptying the object keeps marking.

## R2

Branch `markup-objects-r2` (from `markup-objects` at `808c3e0f4`). Never run
live; `npm run backend:stale` not run (a worktree: the main session's job).

### Commits

- `6cd7e5111` feat(markup): phone routes on markup objects — everything
  below (routes, Submit, undo, old-route adapters, window bridge, R1/D1
  fixes, plan §2.5 text, context docs, file map).
- the next commit: this section.

### Phone routes as built (`mobile_control/host/markup_objects.rs`)

Every route: session cookie, the phone's catalog (`Catalog::for_device`),
`has_folder`, reserved scopes (root, assistant) `404 not_a_project`; a file
only by `?source=files:<token>` (the drawer's gates: `files_off` /
`files_unavailable`, token unsealed per project) or `?source=outbox:<leaf>`
(`markup::validate_source`), else `400 invalid_source`. Mutations need the
exact origin (`403 invalid_origin`). Bodies: `PUT …/at` ≤
`markup::MAX_MARKUP_BODY` (4 MiB), answer 16 KiB, others 1 KiB.

| Route | Body | Answer |
|---|---|---|
| `GET /api/v1/projects/{p}/markups` | | `{ markups: [{ id, fileName, kind, rev, updated, missing, unsent, sent, ticked, asks, rounds: [{ id, at, tab, state }], file, outbox }] }` newest first |
| `GET …/markups/at?source=` | | `{ markup: null \| { v, id, kind, file, fileName, outbox, created, updated, rev, fingerprint, pages, sent: { pages, rounds, log, logRev }, message, messageRev, rounds: [{ id, at, tab, origin, mode, undo, noUndo, state }], ticks: [{ round, page, mark, at }] } }` |
| `PUT …/markups/at?source=` | `{ base, change }` (deny unknown; `change` = `MarkupChange`) | `{ id, rev, ended }`; `409 conflict`, `409 markups_full`, `400 invalid_markup`, `404 file_not_found` (first write, file absent), `404 markup_not_found` |
| `POST …/markups/{id}/finish` | ignored | `{}`; `404 markup_not_found` |
| `POST …/markups/{id}/rounds/{round}` | `{ state: "done" \| "undone" }` | `{ rev, ended }`; `400 invalid_request`, `404 markup_not_found` |
| `GET …/markups/{id}/questions` | | `{ asks: [{ id, file_name, questions: [{ question, header?, options: [{ label, description? }], multi_select, page?, quote? }], tab }] }` oldest first |
| `POST …/markups/{id}/answer` | `{ ask_id, answers: [{ options, other? }] }` | `{ answered: true }`; `409 gone` (not open on this markup), `404 tab_not_found` (asking tab not this phone's), `409 superseded/answered/delivery_failed/not_delivered`, `503 desktop_unavailable` |
| `POST …/markups/{id}/dismiss` | `{ ask_id }` | `{ dismissed: true }` (an ask not open is dismissed already) |
| `GET /api/v1/markups/attention` | | `{ projects: { <public id>: { asks, ticked } } }`, only projects with either |

- `file` = the drawer's `MobileMarkupFile` row (`token, name, kind, size,
  modified, folder?, place`) when the drawer is open, the scope is a git
  project and the object is a project file; else null. `outbox` = the
  stamped leaf of an outbox-copy markup (else null).
- `tab` (round, ask) = the public id of the catalog tab whose schedule
  target is the round's `target` / the ask's asker, or null.
- Listing rows: `GET …/files` entries and both outbox listings (`…/tabs/{t}/
  outbox`, `…/projects/{p}/outbox`) carry `markup: "open" | "needs"` for a
  file with an object (an outbox copy via `markups::identity`); `needs` = an
  open ask on it or ticked marks. Search rows do not.
- Phone Submit (`POST /api/v1/tabs/{tab}/markup`): body takes `markup: {
  base, change }` (optional); answer adds `markup: { id, rev, saved }` when
  the round was recorded. The round: origin `phone`, target the tab's
  schedule target (validated; null when it has none), owner `Phone { tab,
  project }` for an `apply` round with a snapshot. No `markup` key → the
  request's pages move to the sent side (`record_legacy_submit`).
- Phone undo (`…/markup/undo/{undo}` settle/preview/undo): the owner is the
  round's recorded owner when any markup of the tab's project records that
  undo id, else this tab's; a successful undo sets the round `undone`.

### Window side

- New `DesktopRequest::MarkupAsks { request_id, project_ids, markup_id? }` /
  `DesktopResponse::MarkupAsks { projects: { <raw id>: AskView[] } }` on the
  internal desktop socket (raw ids are fine there; nothing of it crosses to
  the phone unfiltered). Answered in Rust by the window's bridge before the
  webview relay (`commands::mobile_control::handle_desktop_stream` →
  `commands::markup_mcp::own_asks`, ≤ 512 projects, own store only). Not a
  mutation; 3 s / 2 s deadlines.
- The host merges its own asks and the window's (`open_asks`, `merge_asks`:
  one per asking tab, the newest) and keeps only well-formed ids/handles. A
  server daemon (`web.on_server()`) never asks a window.
- `DesktopRequest::MarkupQuestions` is no longer sent (variant and the
  window's `markupQuestionsFor` / `listTabMarkupTicks` kept, now unused).

### Decision 13 (old tab-scoped routes)

- `GET …/tabs/{t}/markup/questions[?source]` is answered by the host: with a
  source, the asks that tab made on the file's markup + every tick of that
  markup; without (banner), every open ask the tab made (+ `file_row`) and
  the ticks of rounds sent to the tab. Always `200 { asks, ticks }` — no
  more `503 desktop_unavailable` with no window (the phone already read that
  as "no card").
- answer / dismiss unchanged on the wire; their bodies share `answer_body` /
  `dismiss_body` with the new routes. `markup_held_here` / `markup_here` lost
  their `MarkupQuestions` arm (the R1 adapter spots); the host's answer now
  refuses `gone` for a host-held ask another tab made (before, it would have
  held the prompt for the route's tab).

### Wire cross-check R1 ↔ D1

Field by field over `markups_*`, `pdf_markup_submit`, `markup_mcp_*`, the
object / summary / change / saved / round-state shapes, `markupCallCode`,
the events. Found:

1. **Fixed (D1 vs plan §2.2)**: `emitMarkupChanged` (`MobileBridgeHost.tsx`)
   rang only `markup-mcp-changed`, so a Mobile-host object write (a phone
   save, Submit, Finish, an agent tick in a host tab) never refreshed the
   desktop's open views or markups list. Now also `markups-changed {}` (no
   project id: every project re-reads; both listeners accept that), each
   emit independent. Test: `MobileMarkupPoke.test.ts` (2 new cases).
2. **Fixed (R1 vs plan §1.1)**: `markups_finish` ended the object but left
   its asks open. It now dismisses them in both processes
   (`dismiss_markup_asks`); the phone's Finish does the same. Test:
   `the_window_reaches_the_asks_the_host_holds` (extended).
3. **Not fixed, now unreachable from the phone**: D1's `listTabMarkupTicks`
   filters ticks by `by === tab`, R1's `tab_ticks` returns every tick of the
   file's markup (or of rounds sent to the tab); and `markupsOf` matches a
   file by `row.file === file`, which misses an outbox copy of a project file
   (identity is the project file). Both live only on the window's
   `MarkupQuestions` path, which the host no longer calls; the host's
   adapter follows R1's semantics. Delete in a follow-up.
4. Checked, no mismatch: `MarkupChange` keys and `PageChange { size, marks }`
   (deny unknown both sides), `Saved { id, rev, ended }` (`id: ""` for a
   no-op first write passes `sync.ts`'s string check), `Fingerprint`,
   `WireRound` (pages/words pass through), round/tick casing (`noUndo`,
   `logRev`, `messageRev`), `RoundState` lowercase, error codes (`conflict`,
   `markups_full`, `invalid_markup`, `markup_not_found`), `SubmitMarkup {
   base, change }` + `target`, `markups-changed` payload.

### Daemon / browser client

`markups_*` are `Core` with `core_dispatch` rows (R1), in
`CONVERTED_COMMAND_FILES`; the daemon installs both hooks
(`serve_everything`). The new routes run in the daemon too and ask no
window there (`on_server`). No gap found; no new command (no
`command_class` / `commandClasses.ts` change).

### Choices and gotchas

- Store shared across tests: `markup_mcp`'s asks are one process-wide store
  keyed by raw project id, and every host test uses the same `RAW_PROJECT`.
  Markup tests give their tab its own schedule target
  (`bind_schedule_target_as`) and count asks per markup handle, never per
  project. `attention` counts only asks on the project's open markups.
- `mint_round` moved to `services::markups` (pub), shared by both Submits.
- `markup_tab` now returns the resolved source (and root) instead of a
  project-relative path; `markup_objects::phone_source` is the one parser.
- A `PUT …/at` that leaves the object empty ends it only when no ask (either
  process) holds it.
- Finish dismisses after ending, so a closing ask cannot end it first.

### Contract changes (written into plan §2.5)

- **`outbox: <leaf> | null`** on `MobileMarkupSummary` and
  `MobileMarkupObject` (and `fileName` on the object): the phone needs the
  stamped leaf to open an outbox-copy markup it has no row for.
- The object's phone fields spelled out (`rounds[].tab`, ticks without `by`).
- Questions route asks named: `{ id, file_name, questions, tab }`.
- `attention` leaves out projects with nothing.

### Gates

`scripts/gates.sh` (selected by the diff) on the tree of `6cd7e5111`: all
passed — brand, whitespace, `npm run lint`, the three clippy runs at
`-D warnings`, `npm run build`, vitest `--changed` (38 files, 325 tests),
`cargo test -p tabtivity -p app-serverd`, the daemon build
(`--no-default-features --lib --test server_secrets`). The lib alone: 7303
passed, 23 ignored. Touched modules (`mobile_control`, `commands::markup*`,
`commands::pdf_markup`, `services::markups`): 771 passed, 2 ignored. New or
rewritten tests: `markup_object_routes_answer_from_the_files_and_leak_nothing`,
`markup_asks_ask_the_window_by_project_and_read_its_views`, the three host
markup-question tests, the two Submit tests, the window/host ask test, route
tables (`AUTHENTICATED_GETS` +4, assistant-scope not-a-project +8).
`scripts/privacy-check.sh` passed. Not run live; `backend:stale` not run.

### Flagged for user

- Contract addition `outbox` (and `fileName`) on the phone's summary/object,
  and the ask's field name `tab` — P1 built against §2.5 in parallel and
  may have mocked other names.
- The tab-scoped questions route no longer answers `503` without a window.
- Tick semantics differ between D1's window path (`by`) and R1's (file /
  round) — see cross-check 3; the phone gets R1's.
- `DesktopRequest::MarkupQuestions`, `markupQuestionsFor`,
  `listTabMarkupTicks`, `commands::markup_mcp::tab_asks` / `tab_ticks` are
  now dead on the phone path; removal left for a cleanup.

## P1

Phone views and navigation (plan §5, §6, phone half of §7–§8), branch
`markup-objects-p1` from `markup-objects` at 808c3e0f4. Checked against R2's
section as built (`git show markup-objects:docs/markup_objects_handoff.md`,
`## R2`, and its plan §2.5): the transport, the fake host in the tests and
the view use R2's shapes; this branch does not contain R2 itself.

### Commits

- `ef05d4b09` markup(phone): Mark up view on the file's markup object —
  item 1 (transport + view on the object, poll, offline pending, legacy
  adoption).
- `319b0b721` markup(phone): navigate the project's markups — items 2–5
  (list and all seven doors, landing / Next chip / switch in place /
  Finish, strings, untested ids, help, context, file map, QA boxes). One
  commit: the items share `MarkupView`, `Project.tsx` and `Terminal.tsx`.

### Requests and answers (as `mobile-web/src/api.ts` sends them)

Base `/api/v1/projects/{p}/markups`.

- `GET {base}` → `{ markups: Summary[] }`, a summary
  `{ id: "mk-…", kind, file: Row | null, outbox: leaf | null, fileName,
  missing, rev, updated, unsent, sent, ticked, asks, rounds: [{ id, at,
  state, tab }] }` (`listMarkups`, rows validated in `readSummary`).
- `GET {base}/at?source=files:<token>|outbox:<leaf>` → `{ markup: Object |
  null }` (`readMarkupAt`); `PUT` same URL `{ base, change }` →
  `{ id, rev, ended }` (`saveMarkupAt`; `409 conflict` → `isConflict`).
- `POST {base}/{id}/finish` (no body) (`finishMarkup`).
- `POST {base}/{id}/rounds/{round}` `{ state: "done" | "undone" }` →
  `{ rev, ended }` (`setMarkupRoundState`; the view sends `done` on the
  tab's finish edge for a round still `out`).
- `GET {base}/{id}/questions` → `{ asks: [{ id, file_name, questions, tab }] }`;
  `POST {base}/{id}/answer` `{ ask_id, answers }`; `POST {base}/{id}/dismiss`
  `{ ask_id }`.
- `GET /api/v1/markups/attention` → `{ projects: { <id>: { asks, ticked } } }`
  (missing = zero; `readMarkupAttention` keeps the nonzero ones).
- Submit `POST /api/v1/tabs/{t}/markup` adds `markup: { base, change }`
  (`change` = `encodeChange(known, after)`: the sent side and log after the
  round, `message: ""` when the object had one, `kind` for a new object);
  the answer's `markup: { id, rev, saved }` is taken through
  `sync.acknowledge` when `saved`.
- Listing rows (`…/files`, both outbox listings) are read for
  `markup: "open" | "needs"` (`OutboxFile.markup`, `ProjectFileEntry.markup`).

### What each part does

- `MarkupView`: source fixed at mount; agent layer through
  `createMarkupSync(markupsTransport(p), source)`; rounds/ticks/message
  from the object (`viewRounds`, `roundCarry`), asks for every tab
  (`useMarkupObjectAsks`, the card names the tab via `tabLabel`); the next
  Submit goes to the newest round's tab (`MarkupNewTab.linked`); a write
  that fails → `savePending` (storage "pending", strings
  `mobile.markup.pending`), retried on `online` and every 3 s while
  pending, replayed on the next open; legacy record adopted once for the
  file's key and, through an outbox copy, the copy's key (`legacyCopy`
  replaces `adoptFrom`). Remarks, Black out and `tab:` projects keep the
  phone store (no project = no object; stamps and `moveLayer` stay).
- `markup/projectMarkups.ts`: one cached list per project, ref-counted 3 s
  visible poll, agent edges read at once; tabs come from `noteTabs` or the
  project detail (≤ every 15 s when a row names an unknown tab).
- `MarkupsSheet.tsx`: `MarkupsSheet` (sections, ⋯ → `MarkupActionsSheet`,
  `current` checks a row, `tabId` filters to a tab's markups),
  `MarkupCard` (the strip), `factText`.
- Doors: Project strip (3 + All markups), drawer row (`ProjectFiles`
  `markups`, project screen and Focus), head switcher + Next chip
  (`onSwitch` on `OutboxViewer`/`MarkupView`; hosts: Project's viewers and
  Terminal's asked-file viewer), chat bar (`Terminal` `tabMarkups`, shown
  when no viewer is tucked away and no question banner shows), Home ✎ +
  Needs you row (`markupsRequest.ts`), `MarkupDot` on library rows and
  outbox tiles, Focus banner falls back to the project list's markup with
  that file name (`markupAskOpen`).
- Landing: `landing()` once per markup after the object, its asks and the
  pages are in; the last page per markup in `markup/lastPage.ts`
  (localStorage, 100, forgotten when it ends and by Forget this device).

### Shared-core changes (`mobile-web/src/markup/`, desktop imports them)

Plan §3 text updated in the same commit:
- `sync.ts`: `dispose()` no longer drops a waiting draft — it is written,
  unheard (a view closed right after a stroke kept the stroke only in
  memory). `acknowledge` re-reads with an adopt hint (the acknowledged
  layer), so the view's older layer is not written back over the host's
  Submit write. **The desktop had the same race** (D1's Submit path); it is
  fixed for both by this change — worth a desktop click-through.
- `store.ts` `adoptLegacyLayer`: extra `fingerprint` (stamped when the
  record is a copy's) and returns the record's undo steps (`past`).
- `wire.ts`: `internSteps` (undo steps read back apart share the decoded
  layer's marks, so undo labels "Undo draw" stay right).
- New pure modules: `markupRows.ts`, `nextChip.ts`, `openTarget.ts`,
  `lastPage.ts`, `markupsRequest.ts`, `projectMarkups.ts`.

No §2.5 contract change: an earlier draft's `PhoneMarkupFile.from` was
dropped for R2's `outbox` leaf.

### Choices and gotchas

- A file opened by name alone (an outbox copy from the list before the
  outbox was read) has size/time 0: no fingerprint is stamped or compared
  then (`printKnown`); hosts pass the listed row when they have it
  (`withOutboxRow`).
- Old phone-only markup cards (`marked`, `tab`) are read as plain file
  cards, not dropped: a never-reopened legacy layer keeps a door; it is
  adopted when the file opens. `recoverCards.ts` is gone, so a legacy layer
  whose card is gone is reached only through the files library / gallery.
- Finish from a view that opened straight into Mark up (a picture) leaves
  the view in Mark up, emptied, with "Markup finished" — "back to reading"
  applies to a view opened as a reader (the existing ended path).
- The Needs you Markups row is in the Classic list only; Lantern's Quay
  deck does not show it (the project rows' ✎ shows in both).
- The chat bar and the Focus banner never show together; the banner wins.
- `MobileMarkupTabs.test.tsx` now covers the strip, the sheet and the drawer
  row instead of the cards.

### Gates

`scripts/gates.sh` (changed set) green for both commits: brand,
whitespace, lint (no new warnings; the Terminal `exhaustive-deps` warning
predates this), build, vitest `--changed`; for the second also clippy ×3,
`cargo test -p tabtivity -p app-serverd`, the daemon lib test (docs/help
counts as backend). Full mobile suite before the last test file: 321 files,
3484 tests passed; `MobileMarkupNav.test.tsx` adds 4. Test files: base
808c3e0f4 had 1467 under `src/__tests__`, now 1473 (6 new: ObjectView,
ObjectsApi, ProjectMarkups, Rows, Nav, the fake helper). Not run live.

### Flagged for the user

- The acknowledge race fix changes the shared queue the desktop uses.
- Legacy cards kept as plain cards (above) instead of dropped.
- `mobile.markup.tabs` register row reworded (the cards are gone; the id
  still tags the "Marks go to the … tab" line).
- The 3 s list poll also runs while an agent tab's Focus chat of a project
  is on screen (the chat bar), beside the question banner's own poll.

### Click-through (phone, after `npm run backend:stale` says the window has
R1/R2 and `npm run mobile:bundle`)

1. Project screen: draw on a project PDF from the 📁 drawer, close → a
   Markup card under the tabs ("2 not sent"); ⋯ → Open / Finish…
2. Drawer: swipe left → **✎ Markups** (count) → the sheet.
3. Two markups open: in Mark up the name reads **name ▾** → pick the other
   → switches; Back → the project screen.
4. Send to agent, then open that agent's chat → bar "✎ file · … is
   working" → Open.
5. Home: with an agent question on a markup → ✎ beside the project, Needs
   you → **Markups** → the project opens with the sheet up.
6. Files library / 🖼 gallery: ✎ beside the marked file, ✎! while it waits.
7. Focus banner "The agent asks about file" for a markup started on the
   desktop → **Open** opens it.
