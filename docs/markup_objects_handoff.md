# Markup objects — handoff

Plan: `docs/markup_objects_plan.md`. One section per implementer.

## D1

Branch `markup-objects-d1` (from `markup-objects`). Never run live.

### Commits

| sha | What |
|---|---|
| `96340d7bf` | Another session's uncommitted work, carried byte for byte: `markupHostTab.ts` (the hosting agent tab as the default target), its hunks in `usePdfMarkup.ts` / `TerminalReaderView.tsx` / `PdfMarkupCore.test.ts`, one file-map row. Those lines are unchanged since. |
| `ab6fcf9f6` | §3 shared core: `mobile-web/src/markup/{object,wire,sync}.ts` (new), `store.ts` additions; `src/__tests__/mobile/MarkupObjectCore.test.ts` (35 tests). |
| (the commit after, "markup: desktop on markup objects") | §4 desktop, §7 desktop adoption, §8 desktop docs/strings/tags, test rewrites; small core additions (below). |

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
