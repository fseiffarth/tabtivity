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
