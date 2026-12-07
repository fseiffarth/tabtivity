# Mark up — stability and native usability (2026-12-07)

Goal: Mark up on the desktop and the phone PWA loses no marks, undoes what the
reader expects, shows what was marked, and cannot be mistaken for the mode that
writes into the PDF. Three scouts read the code (editing model, native feel and
naming, stability and performance); this plan is what three implementers build
from their reports. No mark-format change, no backend change, no new crate.

## Fixed decisions

Reviewers and implementers do not reopen these.

1. **Names (the user chose, 2026-12-07): Mark up · Remarks.** The agent mode
   stays "Mark up". The phone's "Annotate" becomes "Remarks", the desktop's
   existing word for highlights and notes written into the PDF. Black out
   keeps its name. Key ids do not change, only values.
2. **Words per language.** Each language uses the word its desktop Remarks
   pane already uses for Remarks. The Mark up word must differ from it and
   from the image viewer's "✎ Annotate": fr "Marquer", it "Segna" (today both
   say "Annoter" / "Annota" for both modes). es Black out becomes "Censurar"
   (today "Tachar", the strike-through mark's word). The image viewer's
   "✎ Annotate" keeps its label.
3. **Main buttons say the destination (the user chose):** Mark up "Send to
   agent", Remarks "Save into PDF", phone Black out "Make copy" (it has that
   already). Other strings and help pages that name the button follow.
4. **One destination line per mode**, shown while that layer has no marks:
   Mark up "Goes to the agent when you send. The PDF stays as it is.", Remarks
   "Written into this PDF when you save.", phone Black out "Only a copy is
   blacked out." Existing classes only (phone `.markup-hint`, desktop
   `file-viewer-pdf-redact-hint`); no colour coding per mode.
5. **Stacking = picking, not reordering.** Highlights and boxes paint with
   multiply, so paint order barely shows. No bring-to-front control. A click
   picks the mark under the pointer (ink within reach first, then the smallest
   box, then the topmost); the same spot clicked again steps to the mark
   beneath.
6. **The marks history is a list, not a timeline:** marks by page, sent marks
   grouped by round from `sent.log` ("Sent earlier" past `MAX_LOGGED_ROUNDS`).
   A row jumps to and selects its mark; ✕ removes it as one undo step.
7. **Undo stays whole-layer snapshots.** Steps get a description computed from
   two snapshots (nothing new stored), so the 20 persisted steps are described
   too.
8. Keep it simple: no auto pins, no colour meanings, no new animation loop, no
   animated blurred shadow.
9. **A message with the marks (the user asked, 2026-12-07)** rides the
   Submit's existing `instruction` field: lead-in line + message, then the
   instruction that would have applied (`withMarkupMessage`,
   `mobile-web/src/markupInstruction.ts`). No backend field. It is one field
   beside the main button, cleared after a round is sent, kept when sending
   fails. A round still needs at least one mark.
10. **A typed note is an object (the user asked: moving and editing typed
    text is not good).** Under the note tool and the select tool a click or
    tap selects a note, a drag moves it, a second click/tap (or double click,
    or Enter) edits it. The editor sits where the text is drawn, in the
    note's size and colour, and the drawn note is hidden while it is edited.
    A click outside saves (an empty note goes), Escape cancels. A note just
    typed stays selected.
11. New surfaces carry an `UntestedTag` pill and a row in `src/lib/untested.ts`.
   Desktop rows go after the last `desktop.markup.*` row, phone rows after the
   last `mobile.markup.*` row. New dictionary keys: desktop in the
   `pdfMarkup.*` block, phone in the `mobile.markup.*` block, shared step
   words in a `markupStep.*` block, in all five dictionaries.

## Agent steps

| Step | Agent | Files | Runs |
|---|---|---|---|
| 1 Core + words | implementer 1 | `mobile-web/src/markup/{layer,store,rasterize}.ts`, core tests, `src/lib/i18n/*.ts` (values, `markupStep.*`), `docs/help/` | first, alone |
| 2 Desktop | implementer 2 | `src/components/embed/pdf/{usePdfMarkup.ts,PdfMarkup*.tsx,PdfViewer.tsx}` (markup parts), `embed/fileViewer/ImageView.tsx` (markup keys), `src/lib/viewers/pdfMarkup.ts`, desktop tests | after 1, beside 3 |
| 3 Phone | implementer 3 | `mobile-web/src/components/MarkupView.tsx`, `mobile-web/src/markup/dock.tsx`, `mobile-web/src/style.css` (markup rules), phone tests | after 1, beside 2 |

Steps 2 and 3 share no file except the dictionaries, `src/lib/untested.ts` and
`docs/filemap_frontend.md`, where each stays in its own block (decision 11).
Neither edits `mobile-web/src/markup/{layer,store,rasterize}.ts`; a core gap
found in phase 2 is reported, and only a bug fix with a test may touch the core.

## Step 1 — shared core and words

Core, each with unit tests beside the existing core tests
(`src/__tests__/mobile/`, `src/__tests__/pdf/PdfMarkupTools.test.ts`,
`PdfMarkupStorage.test.tsx`):

1. `layer.ts` `describeStep(before, after)`: what a step changed, from mark and
   page identity (snapshots share untouched objects): a verb (draw, erase,
   move, restyle, clear, approve, send or the like), the count, the pages, and
   the marks present only in `after` (page + indices) so a host can select
   what an undo brought back. `null` for no change.
2. `layer.ts` `marksAt(page, x, y, radius)`: every unsent mark hit there, in
   pick order (decision 5). `markAt` keeps its meaning or becomes its first
   element; say which.
3. `layer.ts` `listMarks(layer)`: rows for the list (decision 6): page, index,
   kind, colour, note/comment text, sent or not, the round's position. Words
   under a mark stay with the hosts (`anchors.ts`).
4. `layer.ts` `pasteMarks(layer, n, size, marks, at)`: marks copied onto a
   page (comments dropped as `copyMarks` does, scaled when the page size
   differs, `canAddAll` checked) → `{ layer, indices }`.
5. `layer.ts` `commit(history, next, merge?)`: an optional merge key; a commit
   whose key equals the last commit's replaces the present without a new undo
   step (a run of nudges, colour taps on one selection). Any undo, redo or
   keyless commit ends the run.
6. `layer.ts` a `markSent` path that moves only the mark objects a given
   snapshot held: marks added, restored or changed after the Submit request
   was built stay unsent.
7. `layer.ts` `remarkAround(page, index)`: the handwritten remark a stroke
   belongs to (strokes drawn one after another, same colour, boxes within
   `TICK_GROUP_GAP`), bounded so a dense page does not chain.
8. `store.ts` durability: `put`/`delete` resolve on the transaction's
   `oncomplete` and reject on `onabort`/`onerror` (as
   `mobile-web/src/thumbs.ts` does); `db.onclose` drops the cached connection
   and a save retries once on `InvalidStateError`.
9. `store.ts` Clear all stays undoable: an empty layer whose `past` is
   non-empty keeps its record; `loadLayer` drops such a record older than 7
   days; `layerKeys` (used by `recoverCards.ts`) skips empty layers.
10. `store.ts` no blind overwrite: `saveLayer` takes the `saved` stamp the view
    last saw, reads the record inside the readwrite transaction and refuses
    (a distinct result) when a newer one is there. A load that came back
    "unavailable" has no stamp: saving stays off for that key until a load
    succeeds. Export what a host needs to follow this.
11. `rasterize.ts`: a helper that tells whether a page's new marks are the
    painted ones plus marks appended at the end, and paints only those;
    `CommittedMarks` reuses its canvas instead of allocating one per rebuild.

12. `markupInstruction.ts`: `MAX_MARKUP_MESSAGE`, `cleanMarkupMessage`,
    `withMarkupMessage(instruction, direct, message)` (decision 9), and the
    `markupMessage.*` dictionary keys.
13. `layer.ts` `noteAt(page, x, y, pad = 0)`: a reach around the note's box.

Words (decisions 1–4), values only, all five dictionaries, plus `docs/help/`
(`mobile.md`, `files-and-viewers.md`) and tests that assert the old words.
Where one key serves two modes, add the second key and list it in the report
for steps 2 and 3 to wire. Add `markupStep.*` (step verbs, "Undo {step}",
"Redo {step}", "{step} · page {page}").

## Step 2 — desktop

Stability first:

1. One `canStep` guard for undo, redo and Clear in `usePdfMarkup.ts`, checked
   by the dock, the toolbar and the Ctrl+Z / Ctrl+Y paths in `PdfViewer.tsx`
   and `ImageView.tsx`: not while a Submit is in flight, a note editor is
   open, or a gesture/scratch is under way. The note draft carries its mark
   object and finds the index when saved.
2. After a Submit, move only the snapshot's marks to sent (step 1 item 6).
3. Hold-E quick eraser: key-up matched on `code === "KeyE"` whatever the
   modifiers; the hold ends on window `blur`, `visibilitychange` and when the
   viewer loses focus.
4. Layer and wet canvases sized through `pdfRasterRatio` (the page canvas's
   pixel cap), not width alone.
5. Saving follows step 1 item 10: a refused save reloads the newer record and
   tells the reader once; a failed load keeps saving off and says so.

Usability:

6. Undo/redo describe the step (dock titles, the strip's count span), scroll
   to the changed page when it is off screen and reselect restored marks while
   the select tool is armed. The toolbar's Undo/Redo drive the marks while
   marking.
7. Picking (decision 5): `marksAt`, repeat-click cycling, an unmoved click
   inside the selection re-picks; a double click selects the remark
   (`remarkAround`).
8. Keys with a selection: arrows nudge (Shift = 10×, merged into one undo
   step), Ctrl+A the page's marks, Ctrl+D duplicate, Ctrl+C / Ctrl+V onto the
   visible page; `,` `.` previous / next mark. Add the markup keys to
   `docs/help/keyboard.md`.
9. Marks list (decision 6): a panel opened from the strip, built on the shared
   menu/panel frame (the `add-menu` skill), rows with the words under the mark.
10. The strip shows the destination line while there are no marks, and its
    main button reads "Send to agent".
11. A committed stroke paints only the appended marks (step 1 item 11); a page
    with no marks and no gesture keeps a 0 × 0 layer canvas.
12. Message field in the send header before "Send to agent" (decision 9):
    one line that grows, Ctrl+Enter sends, sent through `withMarkupMessage`.
13. Notes (decision 10): select / drag / edit as one object under the note
    and select tools, a grab cursor over a note, `noteAt` with a few points
    of reach, the editor in place of the drawn text (not a card beside it),
    click outside saves, the text size stepped smaller / larger in the
    editor, Delete removes a selected note, the selection outline matching
    the drawn text.

## Step 3 — phone

Stability first:

1. ↶ ↷ and Clear page / Clear all are off while sending or while a note is
   open; the note draft carries its mark object.
2. After a Submit, move only the snapshot's marks to sent.
3. `touches` is emptied in `onTouchEnd` when no touch is left; `penDown`
   resets in `abandonGesture` and `switchLayer`.
4. Saving follows step 1 item 10 (failed load keeps saving off and says so).

Usability:

5. Modes told apart (decisions 1–4): the destination line, the main button's
   verb, the mode word in the dialog's label, ⋯ showing only the rows of the
   open layer, a has-marks dot on Remarks and Black out in the reader head,
   and a pen touch reopening the layer that has pending marks.
6. Done with unsaved remarks, or with black-out areas and no copy made, asks
   first (`OptionSheet`: save / keep for later / discard). Mark up keeps its
   quiet keep.
7. The dock fits the screen: below about 440 px Undo and Redo sit in the head
   beside Done; 44 px targets under `(pointer: coarse)`.
8. Back closes one thing at a time: sheet, then selection, then the mode
   (`useBackLayer`).
9. Undo/redo say what changed and where; tapping the toast jumps there;
   restored marks come back selected while the select tool is armed.
10. Picking (decision 5) with repeat-tap cycling; a double tap selects the
    remark.
11. Marks list (decision 6) as a sheet under ⋯.
12. A corner handle resizes the selection (`resizeMarks`, 44 px target). The
    view's own `selectionBox` (x, y, w, h) is not the core's (x0, y0, x1, y1).
13. Hardware keyboard: ⌘/Ctrl+Z, ⇧⌘Z, Delete for the selection, Escape (sheet
    → selection → Done); never inside a note or comment field.
14. A committed stroke paints only the appended marks; empty layer canvases
    stay 0 × 0.
15. Message field (decision 9): one tap from the main button's side, shown as
    set once it holds text, typed over the on-screen keyboard, sent through
    `withMarkupMessage`.
16. Notes (decision 10): tap selects, drag moves (finger reach through
    `noteAt`'s `pad`), tap again edits; the editor in place of the drawn
    text and kept above the on-screen keyboard (`visualViewport`); text size
    smaller / larger; the selection's ✕ removes the note.

## Step 4 — rounds list (added 2026-12-07)

The user: "With stacking I also mean consecutive marks on the same file", and
chose **Rounds list** from four options (not chosen: send without waiting,
telling rounds apart on the page, adding to the waiting round).

Before: a view tracked one round. A second Send replaced the first round's
status and dropped its Undo; a round sent while the one before was still
under way got a before-snapshot taken in the middle of that one.

Fixed decisions:

1. Every round sent on the file while the view is open stays listed in the
   Agent panel (desktop) / Agent sheet (phone), newest first, under the live
   round: "Round n", its mark count (from `sent.log` by log id), how it ended
   (`pastRoundState`: finished, sent, continued in round n+1, undone) and its
   own Undo. Round numbers count down from `layer.sent.rounds` (the live
   round's).
2. Undo comes off newest first (`canUndoPast`): a row offers Undo only when
   no newer round still holds one and the agent is not at work. The backend's
   own refusal (files changed since) stays the last word.
3. A round sent while the one before was still under way joins it
   (`stackRound`): the new round carries the earlier round's undo, settled at
   its own finish, and that one Undo puts both back (`RoundUndo.also`; the
   undo forgets every log id in `undoLogIds`). The earlier row reads
   "Continued in round n+1".
4. The list lives in memory with the view, like the round itself; marks sent
   in earlier sessions stay in the Marks list.
5. **Make these changes** is the same round's follow-up, never a new row.

Core (landed first, `mobile-web/src/markup/submitState.ts`): `PastRound`,
`stackRound`, `canUndoPast`, `undonePast`, `pastHoldsUndo`, `pastRoundState`,
`undoLogIds`, `Round.logId` (`startRound`'s fifth argument), `markupRounds.*`
words. Hosts: desktop `usePdfMarkup.ts` + `PdfMarkupAgentPanel.tsx`, phone
`MarkupView.tsx`; each host's preview / confirm / failure path takes the row's
undo instead of only the live round's.

## Not in this run

Gesture previews off React state and dirty-rectangle repaints (scouts'
optimizations 2, 3), coalesced saves off the pen lift, a `BroadcastChannel`
between two views of one file, tool letters on the iPad keyboard, pencil hover
preview, the page picture held twice on the phone. Each is a later, separate
change.

## Status

- Step 1 landed on develop 2026-12-07: `bc2a9233d` (core), `2dd25e55d`
  (words). Gates green in the worktree. Never run live.
  - Words now: en Mark up / Remarks, de Markieren / Anmerkungen, es Marcar /
    Comentarios, fr Marquer / Remarques, it Segna / Osservazioni; es Black out
    "Censurar".
  - Flagged: an `apply` round that falls back to `list` (no undo snapshot)
    appends the backend's fallback guard to any given instruction, so a round
    sent with a message then reads "make the changes … do not change any file
    yet". Safe, but contradictory; a backend `message` field of its own would
    remove it.
- Step 2 (desktop) landed on develop 2026-12-07: `8e52ce0b1`, `5ba812b4a`,
  `40282036a`, `7484875a5`. All 13 items. New files `PdfMarkupList.tsx`,
  `markupEdit.ts`; tests `PdfMarkupUsability.test.tsx`.
- Step 3 (phone) landed on develop 2026-12-07: `77ec998c9` … `27eae21f4`
  (seven commits). All 16 items. New files `MarkupNoteEditor.tsx`,
  `MarkupMessageSheet.tsx`, `MarkupMarksSheet.tsx`,
  `markup/{noteMetrics,keyboardInset,stepWords,layerPaint}.ts`.
- Gates over the combined range (`scripts/gates.sh --base 2dd25e55d` in a
  clean worktree): all pass. Never run live; QA boxes under 31bt in
  `todo/group-h-crossplatform.md`.
- Regression tests checked 2026-12-07: for each of the 15 stability fixes
  (6 desktop, 6 phone, 3 store) the fix was taken out in a clean worktree and
  its test went red.
- Step 4 (rounds list) landed 2026-12-07: core `a7021aa89`, desktop
  `4d81d3131` (`PdfMarkupRounds.test.tsx`), phone `533ced757`
  (`MarkupRoundsList.tsx`, `MobileMarkupRoundsList.test.tsx`). Untested ids
  `desktop.markup.rounds`, `mobile.markup.roundsList` (`mobile.markup.rounds`
  was taken). Open: a round only followed after reopening the view, then
  followed by a Send, is a row without a mark count.
- Driven in a real engine 2026-12-07, outside the app (the probe in the
  ignored `tmp/markup-usability-probe/`: the real views, synthetic pointers
  and keys, the engine's own screenshots):
  - Phone `MarkupView` in WebKitGTK at 390 × 844 and 360 × 780 and in
    headless Firefox: destination line, Send to agent, finger strokes, Undo /
    Redo naming the step (buttons and Ctrl+Z / Ctrl+Y), a note typed, kept
    selected, dragged and edited in place, picking the stroke over a note and
    then the note, the resize handle (one undo step), the marks list (Escape
    closes it), the message sheet. Every step passed.
  - Desktop strip, dock, layer, marks list and hook in WebKitGTK (backend
    answered by the page, real IndexedDB): the same steps with a mouse, the
    strip at 900, 640 and 480 px. Every step passed.
  - Three bugs it found, fixed in `c3329be9c` and `018440be4`: the phone
    dock's last slot was cut off at 390 px; the phone note's bar ran past
    the right edge and made the page scroll sideways; the desktop message
    field was the engine's white box with unreadable light text. Also there:
    the phone note's field no longer goes under 16 px (iOS zooms into a
    smaller focused field), scaled to the note's size instead.
  - Send and the rounds list, both views, in WebKitGTK (`rounds.tsx`,
    `desktop-rounds.tsx`; the backend's answers and the agent's state given
    by the probe): a message leads the instruction ("About these marks, from
    me:") and the field clears; the first round stays listed with its mark
    count and an Undo that waits ("Undo round 2 first"); undo comes off
    newest first, each round through its own settle, preview and undo call;
    a round sent while the one before is at work reads "Continued in round
    n+1" and the one Undo says "Also undoes round n" and uses the earlier
    round's id. Every step passed.
  - Not covered by it: iOS Safari itself, a real pencil or finger, a real
    agent. Seen and left: in a pane under about 490 px the desktop dock is
    wider than the pane.
- Flagged, open:
  - The phone reader's ✕ close leaves Remarks without the question; only
    Done and Back ask.
  - A pen touch that reopens Remarks or Black out switches the layer but
    drops the stroke that touched (the layer loads asynchronously).
  - The desktop marks list is a docked panel in the agent panel's place, on
    the agent panel's frame, not a floating menu.
  - `mobile.markup.marksSent` is in the dictionaries but unused.
  - The regression tests were not each shown to fail without their fix.
  - `ScrollbarStyles.test.ts` and `TypeScale.test.ts` fail on develop before
    and after this run (Lantern rules and a 9px size), not from these files.
