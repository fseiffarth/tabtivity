# Phone decks: handoff between agents

Plan: `docs/phone_deck_plan.md`. Each agent appends a section.

## Step 1 (agent A)

Branch `phone-deck-a` (from develop's plan commit `7581ec4d6`). Commit sha: see
`git log phone-deck-a` (one commit, `feat(mobile): deck read/save and clicker
relay routes for the phone`; the handoff is in it).

### Phone API (`mobile-web/src/api.ts`, all exported)

- `ProjectFileListing.decks?: boolean` — true when the browser and the
  desktop's `deck_presenter` experiment are on. Absent from an older desktop,
  always `false` with `&on=host`. Saving also needs `listing.uploads`.
- `readDeckFile(projectId, token, signal?) -> DeckFileRead`
  `{ text, version, base: ProjectFileEntry | null, assets: Record<src, ProjectFileEntry> }`.
  `GET /api/v1/projects/{id}/files/deck?f=<token>`. `version` = SHA-256 hex of
  the bytes read. `base`: the deck's `base` (deck-relative; `null` = stem +
  `.pdf`) if it sniffs as a PDF, else `null`. `assets`: keyed by the exact
  `src` string in the deck (image objects of `slides[].objects` only, at most
  64 distinct, only rows that sniff `image/*`; a missing/odd one is just
  absent). Load bytes through `viewerFileUrl({ files: projectId }, { name, kind,
  size, modified, ref: row.token })`. Size cap 4 MiB. Text that is not JSON
  still answers (run `parseDeck` yourself).
- `saveDeckFile(projectId, token, version, text) -> { version, file: ProjectFileEntry }`.
  `POST …/files/deck?f=<token>&version=<hex>`, body = the raw deck text
  (`serializeDeck` output), `Content-Type: text/plain`. Send the version the
  last read or save answered; the next save names the *new* version, and the
  row's `token` is the same token (tokens are path-derived and stable) but
  `size`/`modified` are fresh. Saving identical bytes writes nothing and still
  answers 200. Do not send more than `MAX_DECK_FILE` (4 MiB, exported).
- `ApiError.code` (status): `file_changed` (409: stop saving, show Reload),
  `uploads_off` (403: switch off, or the folder starts with a dot),
  `decks_off` (404: experiment off), `files_off` / `project_not_found` /
  `files_unavailable` (404), `file_not_found` (404: gone, or now a link or
  non-file), `unsupported` (415: not a deck name), `invalid` (400: not a JSON
  object with numeric `version` + `slides` array, or bad version string),
  `file_too_large` (413 from the route; an over-limit POST body is cut by the
  layer with status 413 and code `request_failed`), `deck_failed` (500: write
  failed, old bytes put back, retry is safe), `invalid_origin` (403),
  `timeout`, `offline`. A failed save always leaves the file as it was.
- `listPresenting(projectId, signal?) -> { talks: PresentingTalk[], desktop_available? }`,
  `GET …/presenting`. `PresentingTalk`
  `{ id, name, slide, total, step, steps, overlay?, overlays?, stop, notes, black, elapsedMs, paused }`
  (camelCase `elapsedMs`; everything else as in the plan). `{ talks: [] }` with no
  desktop round trip while the experiment/browser is off (no error), and
  `desktop_available: false` with no window. Errors: `project_not_found`,
  `files_unavailable` (box/root console: a decorating card should treat any
  error as "no talks").
- `stepPresenting(projectId, talk, action, from?) -> void`,
  `POST …/presenting/{talk}/step`, body `{ action, from? }`;
  `PresentAction = "next" | "prev" | "next_slide" | "prev_slide" | "black"`.
  Errors: `not_presenting` (404: talk ended or another project's: stop and say
  so), `desktop_unavailable` (503), `decks_off` (404), `invalid_request` (400),
  `invalid_origin` (403). Echo the row's `stop` as `from`.

### Bridge kinds (agent C fills the handler)

`src/components/mobile/MobileBridgeHost.tsx`: request union gained
`{ type: "present_state"; request_id; project_id }` and
`{ type: "present_step"; request_id; project_id; talk; action: PresentRemoteAction; from?: number | null }`;
response union gained `{ status: "present_state"; talks: MobilePresentTalk[] }`
(`MobilePresentTalk` + `PresentRemoteAction` are exported there; shape = the phone's
`PresentingTalk`, camelCase end to end). `project_id` is the **raw** project id
(same as every other kind). The stubs sit in `handleRequest`:
`present_state` → `{ status: "present_state", talks: [] }`, `present_step` →
`{ status: "error", code: "not_presenting", message }` (the sidecar maps it to
404 `not_presenting`; use `{ status: "seen" }` on success). `mutationDomain`:
`present_step` → `"present"` (already done). Rust: `DesktopRequest::PresentState` /
`PresentStep`, `DesktopResponse::PresentState { talks }`, `protocol::PresentAction`,
`MobilePresentTalk` (`protocol.rs`); timeouts 3 s / 2 s; `is_mutation`: only
`PresentStep`. The sidecar re-cleans every row (`deck::clean_talk`: id shape
`[A-Za-z0-9_-]{1,64}` else the row is dropped, name cut to a leaf, notes stripped of
control chars except `\n`/`\t` and capped 8 KiB, counters capped, at most 8 talks), so
the window need not be perfect but should still send leaf names. A window older than
this host answers `unknown_request`: the GET shows no talks, a step is 503.

### Choices

- Raw request body for the save, parsed by `request_body::parse_json::<Value>`
  (`request_body.rs` untouched: its hash is pinned by CodeQL review).
- Save is in place via `ProjectDir::open_existing_for_update`, content CAS with a
  re-check of length + mtime on the descriptor, old bytes written back on
  failure (tested with an injected failing target). A save of identical bytes is
  a no-op. `deck::save` also refuses a dot-segment folder itself (route answers
  `uploads_off` 403 first). Not written to `phone-uploads.jsonl`.
- `files::hidden` is the browser's rule (`.git`, `.tabtivity`, `.env*`...), not "any
  dot": an asset or deck in `.hidden/` is *read* fine; a *save* into any dot
  folder is refused.
- `GET …/presenting` checks `decks_open` before `files_scope`, so an idle poll with
  the experiment off is `{ talks: [] }` even for an unknown project id.
- `uploads_off` is 403 for the deck save (plan), unlike the upload route's 404.
- Switch help text reworded in all five languages (`mobile.projectUploadsHelp`,
  `…AskBody`) and `docs/help/mobile.md` ("Upload here"); `Settings::deck_presenter`'s
  doc comment no longer says the backend never reads it.

### Gotchas

- The `deck_presenter` flag is top-level in `settings.json`, not under the host key.
- `DesktopRequest` is `deny_unknown_fields`; the TS side must send exactly the fields above.
- `MobileMutationList.test.ts` reads `is_mutation` from `protocol.rs`: `PresentStep`
  and the `"present"` domain are in step.
- Fresh worktree target dirs make the first cargo build ~9 min.

### Gate result

Passed: brand-check, `git diff --check`, `npm run lint` (no new warnings),
`npm run build`, all three clippy variants (zero warnings), `cargo test -p
tabtivity -p app-serverd` (7504 passed, 2 failed), `--no-default-features --lib`
(7287 passed, same 2 failed) and `--test server_secrets` (1 passed). New tests:
19 in `deck.rs`, 3 in `host/tests.rs` (deck switches/CAS/leaks, link refusal,
clicker relay), 1 in `protocol/tests.rs`, `MobileDeckApi.test.ts` (8),
`MobileMutationList.test.ts` still green; `src/__tests__/mobile` + `shell` run
alone: 4769 passed, 2 failed.

**Failures not mine (same on develop's tip, files I did not touch):**
`help_mcp::real_corpus_parses` and `the_topics_section_names_every_topic`
(`docs/help/latex-and-presenter.md`: "too many or over-long keywords"),
`i18n.test.ts` "every language covers every English key" (the `deckPresenter.*`
/ `deckSpeakerApp.noEditor` keys missing in de/es/fr/it), `UntestedRegistry`
(row `deckSpeakerApp.window` unused), and `DeckPresentingSleepHold` /
`DeckAudienceUnmount` (look for the old "Present fullscreen" title). The gate's
`vitest --changed` run timed out at 1800 s under load (the cargo gates ran
beside it), so the frontend suite was verified by running `src/__tests__/mobile`
and `shell` directly. `npm run backend:stale`: the open window predates this
build, so the routes (and the phone bundle) need a rebuild + relaunch.

### Flagged for user

- Run `npm run backend:stale`: the routes only exist in a restarted window; until
  then the phone's `decks` flag is absent (text view) and `presenting` 404s.
- Saving a deck from the phone overwrites an existing file under "Phone may add
  files to projects"; the help text now says so. No Undo (git is the undo).

## Step 2 (agent B)

Branch `phone-deck-b` (from agent A's `aa53d4e51`). Feature commit `aa38bb458`
(`feat(mobile): open and edit a deck on the phone`); this handoff is in the next
commit.

### What is there

New `mobile-web/src/components/deck/` (lazy chunk, ~758 KB because
`DeckObjectView` pulls `fonts.ts`/pdf-lib; the phone's entry bundle only grew by
the i18n keys): `DeckPhoneView.tsx` (shell, head, save state, sheets),
`useDeckDocument.ts` (load/parse/save/CAS/autosave/hold/flush),
`useDeckPages.ts` (sealed frame + `useFrameRenderQueue` + serial `snapshot`
thumbnails), `DeckPhoneStage.tsx`, `DeckPhoneRail.tsx`, `DeckEditSheet.tsx`,
`deckTouch.ts` (pure finger math), `deckHistory.ts` (pure undo stack),
`deckOps.ts` (slide edits over `model.ts`); `mobile-web/src/deck.css`;
`OutboxViewer.tsx` dispatch; `FilesLibrary.tsx` passes `deck`.

### The Clicker slot (agent C)

`DeckPhoneView` prop **`headExtra?: ReactNode`**, rendered in the head between
the title and Undo/Redo (also shown when the deck is read-only). Not passed
yet: C passes the button where `OutboxViewer.tsx` renders `<DeckPhoneView …>`
(one JSX line, inside the `if (deckView && deck && "files" in scope)` block
just before the `// A model's Mark up…` comment). `projectId` is
`scope.files`; the open deck's leaf is `file.name`. `OutboxViewer`'s `deck`
prop is `DeckTarget = { editable: boolean }` (exported).

### Changes to the hot files (merge notes)

- `src/lib/viewers/deck/model.ts`: added four pure helpers right before
  "Align & distribute" (`textObjectAt(theme, id)`, `shapeObjectAt(theme, id)`)
  and right before "Presentation sequence" (`duplicateSlideOf(slide)`,
  `removeSlideDurably(deck, slideId)`). Nothing existing was edited.
- `src/components/embed/deck/DeckView.tsx` (the worktree's copy matched, so the
  swaps were made): import list gained the four helpers and lost
  `newInterstitialId`, `newSlideId`, `removeSlides` (now unused); `duplicateSlide`
  body uses `duplicateSlideOf`; `deleteSlide`'s `commit` is
  `removeSlideDurably(d, victim.id)` (the confirm and `hasContent` check stay);
  `addRect`/`addText` call `shapeObjectAt`/`textObjectAt`. If the other
  session's `DeckView`/`model.ts` edits conflict, keep theirs and re-apply
  these five small swaps (or leave `DeckView` alone: the helpers work without
  it, only the duplicate definition returns).
- `src/lib/i18n/{en,de,es,fr,it}.ts`: one contiguous `mobile.deck.*` block (49
  keys) right after `mobile.outbox.untested`; all five languages written,
  because `i18n.test.ts` requires every language to cover every English key.
- `src/lib/untested.ts`: one row `mobile.deck.editor` before
  `mobile.files.split`; pill is in `DeckPhoneView`'s head.
- `docs/help/mobile.md`: new `### Edit a deck on the phone` before `### Scan a
  document` (no new frontmatter keyword: the file is at the 32-keyword cap the
  help corpus test enforces). `docs/filemap_frontend.md`: one row after
  `ModelViewer.tsx`.

### Choices

- Dispatch exactly as the plan: `deck` only from `FilesLibrary`
  (`!onHost && !searching && !showRecents && listing?.decks`, `editable =
  listing.uploads === true`). Favorites, the Focus banner and search hits keep
  the text view. In `OutboxViewer` a deck view turns off the text fetch
  (`isText`), the share prefetch, the offline keep and the viewer's own Back
  layer. A deck that cannot be shown (route says `file_too_large`, missing
  token, chunk failed to load) falls back to the text view
  (`deckFallback`); a parse error or other read failure shows a panel with
  Retry and **Show as text**.
- Save: `useDeckDocument`. Debounce 1.5 s, flush on `visibilitychange: hidden`,
  `pagehide`, unmount and the Close/Back handler (Close flushes first; if the
  flush fails or the deck is held, a "Close without saving?" confirm appears).
  The write is skipped when `serializeDeck(deck)` equals the text last read or
  written (so edit-then-undo writes nothing). A hold (`file_changed`) cancels the
  timer, blocks further edits and offers **Reload** (drops unsaved edits, resets
  history). Other failures show "Not saved" + Retry and the next edit retries;
  `file_too_large`/`uploads_off`/`decks_off` have their own banner line.
- Read-only: no `uploads` (names the switch via `mobile.projectUploads`), `lossy`
  (shows `lossReason`), zero slides ("Open it on the desktop first"). Read-only
  hides Add/Edit/Undo/slide ⋯ but keeps Notes viewing.
- Stage: objects are `DeckObjectView` with `metrics={null}` (CSS wrapping, as
  the plan allows); hidden objects are not drawn; the footer is not drawn.
  Rotated objects can be moved but have no resize handle. Locked objects can be
  selected, never moved or edited. A slide whose anchored page is out of range
  or whose plate failed draws a white page with a one-line note.
- Undo/redo: `deckHistory.ts` is the pure twin of `DeckView`'s inline `apply`
  (600 ms coalescing, cap 100 vs the desktop's 400). A **known duplicate**; a
  drag is one step, typing in the words sheet / notes coalesces by key.
- Slide ⋯ sheet: Add blank slide after, Duplicate, Move earlier/later, Skip in
  talk (`slide.skip`), Delete (confirm only when the slide has content, like the
  desktop; uses `removeSlideDurably`). Object ⋯: Duplicate, Bring forward, Send
  back, Delete.

### Cut

From the plan's cut list: **icons** (not in this round, as ordered). Nothing else
of the list was cut (corner resize, Bring forward/Send back, `snapshot`
thumbnails and coalescing are all in). Also not done, outside the list: no
hardware-keyboard shortcuts (Cmd/Ctrl-Z) in the editor, no pinch-zoom of the
stage, no drawing of the deck footer, no `TextMetrics` loading (CSS wrapping
only), custom fonts fall back to the generic family.

### Gotchas

- `useSealedPdfFrame` imports the phone `api.ts`; the lazy chunk therefore
  imports it too (fine on the phone, never import the deck folder from the
  desktop).
- `tsc` at the repo root type-checks `mobile-web/` too: `useRef<HTMLIFrameElement>(null)`
  is a `RefObject<HTMLIFrameElement>` (not `…| null`).
- The thumbnail `snapshot` requests are serial (`thumb` chain in `useDeckPages`)
  and only for tiles near the viewport (IntersectionObserver; without it every
  tile asks).
- jsdom has no `ResizeObserver` and zero-size boxes: the stage tests stub
  `getBoundingClientRect`; the view tests run with `base: null` except one that
  checks the frame mount and the sealed-row fetch.
- `npm run build` built the phone bundle (`mobile-dist/`) but the running
  sidecar still serves the old one: `npm run backend:stale` territory, a rebuild
  and relaunch are the user's. Never run live.

### Checks (run directly, not through the gate queue)

- `npm run build`: green (tsc, desktop, mobile + bundle, web).
- `npx vitest run src/__tests__/mobile src/__tests__/deck src/__tests__/shell
  src/__tests__/files/FileUtilsEdgeCases.test.ts`: 5231 passed, 5 failed, all
  pre-existing and in files I did not touch (`DeckAudienceUnmount` x2,
  `DeckPresentingSleepHold`, `UntestedRegistry` row `deckSpeakerApp.window`,
  `i18n.test.ts` `deckPresenter.*`/`deckSpeakerApp.noEditor` missing in
  de/es/fr/it). My keys and my `mobile.deck.editor` row are not flagged.
- New tests (44): `MobileDeckPure.test.ts` 21 (touch math, history, delete rule,
  helpers, byte-identical round trip), `MobileDeckDocument.test.tsx` 9 (CAS,
  hold + Reload, flush, no write without an edit, edit-then-undo writes nothing,
  read-only paths, failed save retry, parse/too-large load errors),
  `MobileDeckStage.test.tsx` 7 (select, drag commit once, resize, double tap,
  locked/read-only, cancel), `MobileDeckView.test.tsx` 7 (dispatch with and
  without `deck`/host/other file, text fallback, read-only reason + no write on
  close, save on close, hold + close confirm, plate via the sealed frame).
  `MobileDeckApi.test.ts` (A) still green.
- `npm run lint`: 0 errors (32 repo warnings, none new in my files; the one in
  `DeckView.tsx:448` is old). `scripts/brand-check.sh` ok, `git diff --check`
  clean, `scripts/privacy-check.sh` ok.

### Flagged for user

- Click-through (never run live): desktop Experimental → deck presenter on,
  Mobile → Project files on, Phone may add files on; phone: Files → a
  `.tabdeck.json` → move a box, double-tap text and change it, add a slide
  note, add/duplicate/delete a slide, close → the desktop deck tab reloads with
  it; edit the same deck on the desktop while the phone holds unsaved edits →
  hold with Reload; switch Phone may add files off → read-only with the switch's
  name; turn the iPad sideways → rail on the left.
- The Files library's footer note for a folder with uploads still says
  "Add-only — nothing here can be changed." (`mobile.files.addOnly`), which is no
  longer strictly true now that a deck can be saved over. Not touched (outside
  step 2; wording is the user's call).
- Hardware-keyboard undo/redo and pinch zoom on the stage were left out.

## Step 3 (agent C): the clicker

Branch `phone-deck-c` (from A's commit `aa53d4e51`). Commit sha: see
`git log phone-deck-c` (one feature commit; this section is in it).

### Wire (desktop, `src/lib/viewers/deck/present.ts`)

- `DECK_REMOTE_STATE` (presenter → registry, global event) carries
  `RemoteTalkState` (`talk` = opaque id minted at mount, `scope` = owning project
  id, `name` = leaf, `slide`/`total` frames, `step`/`steps` = build step,
  `overlay`/`overlays` = Beamer page when the frame has several, `stop` = stop
  index, `notes` ≤ 8192 chars, `black`, `elapsedMs`, `paused`, `at`) or
  `{ talk, ended: true }`. `DECK_REMOTE_CMD` (bridge → presenter) carries
  `RemoteCommand { talk, action, from? }`. `remoteNav(action, from)` maps a press
  to the presenter's own `NavAction` (`withFrom` for next/prev/slide; black is
  unstamped); `parseRemoteCommand` checks the payload. Heartbeat 2 s
  (`REMOTE_HEARTBEAT_MS`), expiry 6 s (`REMOTE_EXPIRY_MS`).

### Files

New: `src/components/embed/deck/presenter/useRemoteLink.ts`,
`src/stores/deckRemote.ts`, `mobile-web/src/components/deck/{DeckClicker.tsx,
PresentingCard.tsx, usePresenting.ts, clickerLogic.ts}`, `mobile-web/src/clicker.css`,
tests `src/__tests__/deck/DeckRemoteClicker.test.tsx` (12),
`src/__tests__/mobile/MobileBridgePresent.test.tsx` (6),
`src/__tests__/mobile/MobileDeckClicker.test.tsx` (15).

Shared existing files touched (all surgical):
- `src/components/embed/deck/DeckPresenter.tsx`: +1 import, +2 lines (`useRemoteLink(...)` after `useAudienceLink`).
- `src/components/embed/deck/presenter/presenterLogic.ts`: + imports and `remoteTalkState` (pure) appended.
- `src/lib/viewers/deck/present.ts`: a "phone as a clicker" block before the ink section.
- `src/components/mobile/MobileBridgeHost.tsx`: 2 imports, the two stub `case` lines now call `presentStateFor` / `presentStep` (defined just before `desktopImagesFor`), one `useEffect(() => mobileHostOn ? watchDeckRemote() : undefined, [mobileHostOn])` under `useAlertsFeed`.
- `mobile-web/src/screens/Project.tsx`: 1 import + `<PresentingCard projectId={id} enabled={!!detail && !assistantScope && !viewerUp} />` above the tablet/phone card sections.
- `mobile-web/src/steering/steeringDom.ts`: `OWN_KEYS_SELECTOR` gained `.clicker` (the engine otherwise swallows the arrow keys a Bluetooth clicker sends); `MobileSteeringDom.test.tsx` pins the new string.
- `src/lib/i18n/{en,de,es,fr,it}.ts`: one contiguous `mobile.clicker.*` block (26 keys, all five languages) after `// modelView end`.
- `src/lib/untested.ts`: row `mobile.deck.clicker` after `mobile.outbox.model`.
- `docs/help/latex-and-presenter.md`: new `### The phone as a clicker` before "Writing speaker notes into the deck file"; `docs/filemap_frontend.md`: the presenter row extended, rows for `stores/deckRemote.ts` and the phone clicker files.

### Wiring `DeckPhoneView` (the main agent does it)

B's head slot: pass `<DeckClickerEntry projectId={projectId} deckName={file.name} />`
(from `mobile-web/src/components/deck/PresentingCard.tsx`) as `headExtra`. It polls
`listPresenting` every 5 s, renders nothing unless a talk's `name` equals the deck's
leaf, then a "Clicker" button (with the untested pill) that opens `DeckClicker` full
screen. Lower-level pieces if the wiring wants them: `useDeckPresenting(projectId,
deckName, intervalMs = 5000): PresentingTalk | null` and `<DeckClicker projectId
talkId onClose />` (both in `components/deck/`). I did **not** touch `OutboxViewer.tsx`
(no deck dispatch exists on this base). `DeckClicker` registers its own `useBackLayer`
and closes itself; it is `z-index: 13`, like `.outbox-viewer`, and takes
`clicker.css` with it.

### Choices

- Wire `step`/`steps` = the **build** step (`stop.step + 1` of `maxBuildStep + 1`; an
  interstitial shows the last), `overlay`/`overlays` = the Beamer frame's page, only
  when the frame has more than one (`talkFrame`). `slide` is `pos + 1`.
- Registry expiry is lazy (checked on read and on ingest), no timer. `liveTalks`
  adds the time since receipt to a running clock, so the bridge answers the elapsed
  time *now*.
- The bridge gates on `mobileScope(project_id)?.project` plus the talk's `scope`
  equal to the raw project id; another project's talk and an ended one are
  `not_presenting` with the same words. No check of the experiment flag in the window
  (no presenter exists without it; the sidecar already gates on `decks_open`).
- Black is not stale-checked (a toggle, as in `withFrom`); next/prev/slide echo the
  row's `stop`. After a press the clicker re-polls at once so the next tap carries a
  fresh `from`; a tap inside the round trip is refused by the presenter (the plan's
  "double tap = one stop").
- The clicker's keys: → / PageDown / Space next, ← / PageUp prev, B black; Up/Down stay
  with the notes' scroll. A key press already swallowed by the steering engine
  (`defaultPrevented`) is ignored (`MobileKeydownGuards`).
- `usePresenting` stops for good (until the project changes) on `files_off`,
  `project_not_found`, `files_unavailable`; any other error keeps the last answer and
  retries on the next tick. A step error: `not_presenting`/`decks_off` → "ended",
  `desktop_unavailable` → "desktop window cannot be reached", others → "press did not
  reach". The clicker shows "ended" also when a poll no longer lists the talk.
- A−/A+ (5 sizes, 15–36 px) and the Wake Lock (`holdScreenAwake` from `voiceSession.ts`,
  re-requested when the page returns) are in; nothing was cut.

### Gotchas

- `emit` has no bus in a browser/test double: `useRemoteLink` and the bridge wrap it in
  `Promise.resolve(...).catch`.
- The presenter republishes on `clock` identity change (pause/reset) and every 2 s;
  elapsed time is **not** a republish trigger (the phone and `liveTalks` run it on).
- Both presenters (tab and speaker window) can exist for one deck; each has its own
  talk id, so the phone lists two cards for the same deck then. Not deduplicated.
- `scope === null` (root console) publishes and listens to nothing.

### Checks (in the worktree, not via the shared gate queue)

`npm run build` green; `npm run lint` 0 errors, no new warnings (34 repo-wide, none in
my files); `scripts/brand-check.sh`, `git diff --check`, `scripts/privacy-check.sh` clean.
`vitest run src/__tests__/deck src/__tests__/mobile`: 4079 passed, 4 failed, all
already red before this step (A listed them): `DeckPresentingSleepHold` (1),
`DeckAudienceUnmount` (2), plus `MobileKeydownGuards` which was mine and is fixed
(re-run: green). The three suites above: 33 new tests, all green. `i18n.test.ts`
"every language covers every English key" and `UntestedRegistry` (`deckSpeakerApp.window`)
stay red from the deckPresenter keys, not mine (no `mobile.clicker.*`/`mobile.deck.clicker`
entry in either report). No Rust changed. Not run live.

### Flagged for user

- Live click-through (plan "Verification"): desktop Experimental → Deck presenter on,
  Mobile host on with project files; start Present (tab, then speaker window); phone
  project screen → "Presenting <deck>" card → Clicker → Next steps builds; double tap
  moves one stop; Black then Next only wakes the screen; close the presenter → "The talk
  has ended". Needs the restarted window (`npm run backend:stale`: A's routes) and a
  rebuilt phone bundle (`npm run mobile:bundle`).
- `OWN_KEYS_SELECTOR` change (steering) touches a pinned test; B's deck view may want the
  same treatment if it takes hardware keys.
- The deck presenter's help paragraph mentions the phone needs the project's files switch
  and the experiment; it does not name "Phone may add files" (the clicker needs no write).

## Final review

Reviewer pass over `7581ec4d6..065dd4a4d` (branch `phone-deck-review`).

### What was checked

- **Backend (`deck.rs`, `host/decks.rs`, routes, protocol):** suffix, size, hidden
  segment, `..`/drive/backslash refusals in `resolve`; links refused by the
  no-link walk on read and save (unix and the Windows twin's access flags);
  CAS hashes the bytes read through the same descriptor, then re-checks length and
  mtime; restore-on-failure; write gate (`decks_open` + `uploads_open` +
  `uploads::accepts`, again inside `save`); never creates a file; `&on=host` refused;
  body limit `MAX_DECK + 1` on the route; talk ids validated, names cut to a leaf,
  notes and counters bounded; `present_state` and `present_step` pass `files_scope`
  and the window re-checks the talk against the project. No raw path or project id
  crosses either route.
- **Wire shapes:** phone `api.ts` against the Rust routes, the `DesktopRequest` and
  `DesktopResponse` variants against `MobileBridgeHost` (`type`/`status` tags,
  camelCase talk row, `from` optional), `is_mutation` against `mutationDomain`.
- **Desktop swaps:** `textObjectAt`, `shapeObjectAt`, `duplicateSlideOf` and
  `removeSlideDurably` in `DeckView` are field-for-field the code they replaced
  (the delete now derives `hasContent` from the victim inside `commit`, the same
  value the confirm asked about).
- **Presenter remote:** presses enter through `onNav` -> `navCommand` -> `applyNav`
  (the audience window's path), `withFrom` stamps the movement actions and leaves
  `blank` alone; heartbeat 2 s against expiry 6 s; the end event, the interval and
  the Tauri listener are all released on unmount (`useTauriListener`,
  `subscribeTauri`); `watchDeckRemote` empties the registry when the host turns off.
  **Both presenters at once is moot:** `DeckView` only mounts the in-tab presenter
  when `speakerWin.open()` answers false, so one deck never has two presenters (two
  tabs presenting the same deck would, and would list two cards: fine).
- **Phone lifecycle:** every poll is `useVisiblePoll` (nothing while hidden, stops on
  unmount); the wake lock is released on unmount and re-asked on return; Back layers
  stack (`DeckPhoneView` -> sheet / clicker); the editor flushes on pagehide,
  visibility hidden and unmount, serialised by one queue; opening and closing writes
  nothing; a lossy, empty or read-only deck never writes.
- **Conventions:** i18n keys used all exist in `en.ts` (the parity test fails only
  on the old `deckPresenter.*` / `deckSpeakerApp.noEditor` keys); untested rows
  `mobile.deck.editor` and `mobile.deck.clicker` have their pills; filemap rows
  present; no `any`, no bare `listen()`, no blurred-shadow animation; no new Tauri
  command; `brand-check`, `privacy-check`, `git diff --check` clean.

### Fixed

- **A save whose answer was lost left a false hold** (`useDeckDocument.ts`): the write
  reaches the desktop, the connection drops (or the page is hidden) before the answer;
  the phone keeps the old `version`, so its next save, or Retry with nothing new,
  is refused `file_changed` and the editor holds, and Reload throws away every edit
  made since. Now an unanswered write (`offline`/`timeout`/non-API error) remembers its
  text; a following `file_changed` re-reads the file, and when it holds exactly that
  text the phone adopts its version and carries on. Any other change is still a hold.
  Test: `MobileDeckDocument.test.tsx` "a save whose answer was lost, but landed, ...".

### Flagged for user

- The phone's save is in place (`set_len(0)` + write), as the plan decided; between
  the truncate and the write a desktop reader could see an empty file for
  microseconds. The failure path restores the old bytes. A crash of the sidecar
  between the two would leave an empty deck (git is the undo). Temp + rename needs a
  handle-relative rename on both `ProjectDir` twins.
- Close with unsaved edits and then "Close anyway": the unmount flush still tries the
  save once more, so the edits may be written after the sheet said "without saving".
  Harmless (it is what the user typed), but the wording can mislead.
- The clicker's Black toggles `black` only: with the room on a white blank (`W` on the
  desktop) it switches to black instead of clearing. Same as the audience window's key.
- The clicker finds the deck's own talk by leaf name (`talk.name === deckName`); two
  decks of one name in different folders presenting at once offer the first's clicker.
- A double tap on Next moves one stop (by design, `from`); a fast legitimate second tap
  inside the ~1 s poll is dropped the same way.
- `usePresenting` stops asking for good after `project_not_found` /
  `files_unavailable` until the screen remounts (a box or the root console).
- A desktop deck tab that reconciles a phone-saved deck (new base pages) may write it
  back, which makes the phone's next save a `file_changed` hold: correct, but noisy.

### Check results

- `npm run build`: passes (tsc + desktop, mobile, web, pdf-frame bundles).
- `npm run lint`: 0 errors, 32 warnings (all pre-existing `exhaustive-deps` etc.; none in
  the new files).
- `npx vitest run src/__tests__/mobile src/__tests__/deck src/__tests__/shell`: 481 of 485 files and
  5238 of 5243 tests pass; the five failures are the known, pre-existing ones: `DeckAudienceUnmount` (2) and
  `DeckPresentingSleepHold` (also red at `7581ec4d6`, confirmed), the i18n parity test
  (`deckPresenter.*`, `deckSpeakerApp.noEditor`) and `UntestedRegistry`
  (`deckSpeakerApp.window`).
- `cargo test -q -p tabtivity --lib mobile_control`: 770 passed, 0 failed, 2 ignored.
- `cargo clippy -p tabtivity --all-targets -- -D warnings` and
  `cargo clippy -p tabtivity --no-default-features --lib -- -D warnings`: clean.
- `scripts/brand-check.sh`, `scripts/privacy-check.sh`, `git diff --check`: clean.
- Not run live (never started the app); the help_mcp corpus test sits outside the
  suites listed and was not run.
