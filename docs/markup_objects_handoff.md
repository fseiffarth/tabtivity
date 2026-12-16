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
