# Decks on the phone: open, edit, click through a talk

Status: plan, reviewed against the code 2026-12-20, in implementation.
Handoff: `docs/phone_deck_handoff.md` (created by agent A, appended by B, C).

## Why

A `.tabdeck.json` (older: `.eldeck.json`) opened from the phone's files library
shows its JSON text today. The user wants to open a deck on the phone, edit it
there, and use the phone as a clicker while the desktop presents it.

## Fixed decisions (the user's, 2026-12-20, plus mine; reviewers keep them)

1. **Touch editor, not desktop parity.** Slides rail + stage (the base page with
   the deck's objects drawn over it). Edit a text object's words in place,
   move/resize objects with a finger (rotation shown, not edited), add a text or
   shape (icons only if time is left, see Step 2's cut list), delete/duplicate
   objects, edit speaker notes, reorder and duplicate slides, delete a slide,
   undo/redo. **Not** on the phone: Animate builds, theme panel, fonts, image
   insert, TeX figures, slide LaTeX, export, re-attach of detached layers.
   Objects the phone cannot edit (images, TeX figures) are drawn and can be
   moved/deleted, nothing more. **Delete a slide = the desktop's rule**
   (`DeckView.deleteSlide`): its layers go to `deck.detached` when it has any
   content, and its `anchor.print` (when it has one) is pushed on
   `deck.skippedPrints`, so `reconcile` does not resurrect the page.
2. **The phone does not reconcile.** `reconcile` needs base-page fingerprints
   from pdf.js text; the phone edits the deck as stored and draws each slide on
   its anchored page (`anchor.page`; out of range → a blank plate). The desktop
   reconciles on its next load as it always does. **Parsing is `parseDeck`
   (`sidecar.ts`), writing is `serializeDeck`** — exactly what the desktop
   writes. `normalizeDeck` rebuilds the deck from the fields it knows and drops
   the rest, but it says so: `ParseResult.lossy` (newer `version`, an object
   kind it cannot model, an unreadable slide). **A `lossy` deck opens
   read-only** with its `lossReason` (the desktop refuses to autosave over one
   for the same reason); there is no raw-object patching. A deck that parses
   clean is edited as a `Deck` and written back whole. **Nothing is written
   unless the user made an edit** (opening and closing never saves), and a deck
   `serializeDeck` wrote reads and re-serializes byte-identically (a test).
3. **Write gate = "Phone may add files to projects"** (`project_uploads`,
   default off), on top of project-files access: the save route requires
   `uploads::uploads_open(state_dir)` **and** `uploads::accepts(parent_rel)`
   (no dot-segment folder), exactly the two things the listing's `uploads` flag
   already computes. No new switch. The save is **not** written to the upload
   log (`phone-uploads.jsonl`): its Undo *deletes the file*, which is the wrong
   inverse of an overwrite. Because a save now overwrites an existing file, the
   switch's help text in `i18n/en.ts` (`mobile.projectUploadsHelp`,
   `…AskBody`: "Nothing is overwritten") and any matching sentence in
   `docs/help/mobile.md` must say so — a deck of the project can be saved over,
   nothing else; update the same keys in `de/es/fr/it.ts` where they exist.
4. **The deck editor shows only while the desktop's `deck_presenter`
   experiment is on** (Experimental features use the experiment). The listing
   gains `decks?: boolean` = `deck::decks_open(state_dir)` = `files_open` ∧
   the flag. The flag is a top-level boolean in `settings.json`
   (`deck_presenter`, not under `MOBILE_HOST_KEY`), read per request as raw
   JSON like `discovery::assistant_open`, with the tri-state rule of
   `Settings::experimental` (`schema/settings.rs`): an explicit value wins;
   unset is on only for a profile without `experimental_explicit` that has
   `debug` on; a wrong-typed value closes it. A test holds it against
   `Settings::deck_presenter()`. Without `decks` a deck stays the JSON text
   view it is today; an older desktop omits the field → text view.
   `listing.decks` is `false` on the remote side (`&on=host`).
5. **Save is compare-and-swap on content**, never a blind whole-file write
   (AGENTS: a browser client cannot run a whole-document save). The read route
   returns `version` = SHA-256 hex (`sha2`, as `uploads.rs`) of the bytes read;
   the save sends it back and the backend refuses with `409 file_changed`
   unless the file's current bytes hash to it. On a refusal the phone stops
   saving and shows a hold: **Reload** (drops the phone's unsaved edits) — no
   merging. The desktop `DeckView` already notices a foreign write
   (`useDiskReloadPoll`: reloads when clean, holds when dirty); no desktop
   change needed for that.
6. **The phone only ever writes the deck file itself**: the route refuses any
   name not ending in a deck suffix (a non-empty stem + `.tabdeck.json` or
   `.eldeck.json`, any case — spelled in `deck.rs` beside a comment naming
   `fileUtils.ts DECK_SUFFIXES`), any path with a hidden segment
   (`files::hidden`), any body that is not a JSON object with a numeric
   `version` and a `slides` array, and anything over the cap (4 MiB). It never
   creates a file and never takes `&on=host` (the remote side stays read-only).
   **The write is in place, not temp + rename**: no rename helper exists on
   either `ProjectDir` twin (`files.rs`/`files_windows.rs`), and adding a
   handle-relative rename to both is a cross-OS change this feature does not
   need. The write follows `remarks::save`: `ProjectDir::open(root, parent)`
   (no-link walk) → `open_existing_for_update(name)` (refuses a link or a
   non-regular file, never creates) → read and hash through that same
   descriptor → compare → re-check length and mtime on the descriptor →
   `set_len(0)`, write, `sync_data`; on any failure write the old bytes back
   (held in memory) and answer `Io`. The deck is a tracked text file, so git
   is the second undo.
7. **Assets by sealed row only.** Raw project paths never cross the API
   (`mobile_control` invariant). The deck's `base` and every image `src` are
   **deck-relative** (resolved against the deck's own folder, as the desktop's
   `deckAssets.resolveRel` does; `base: null` means the deck's stem + `.pdf`,
   `pdfPathForDeck`). The read route resolves them in Rust: join onto the
   deck's folder, fold `.`/`..`, refuse an absolute path, a drive, a backslash,
   a hidden segment or anything that climbs above the root, then
   `files::entry(root, rel, key, raw_id)` (no-link walk, sniffed kind, sealed
   token — `None` for anything the browser would not list). Answer:
   `base: Entry|null` (must sniff `application/pdf`) and
   `assets: { [src]: Entry }` for `image` objects only (kind `image/*`, at most
   64 distinct `src`). The phone fetches bytes through the existing `files/raw`
   route (`viewerFileUrl({ files: id }, { …entry, ref: entry.token })`) and
   draws the base pages with the existing sealed PDF frame (`pdf-frame.html`,
   decision 11). A base over `MAX_INBOX_FILE` (24 MiB) or an unreadable one
   draws blank plates, with a one-line note. Custom fonts fall back to the
   family's generic face on the phone.
8. **Autosave like the desktop:** debounced (~1.5 s after the last edit) and
   flushed when the viewer closes or the page hides; a "Saving…/Saved/Not
   saved" state in the head. Without the listing's `uploads` the editor opens
   read-only with a one-line reason (the switch's name), never a
   disabled-looking editor; a `lossy` deck is read-only too (decision 2).
9. **Clicker = phone steers the desktop presenter.** While a `DeckPresenter`
   runs on the desktop (in the main window or in the speaker window), the phone
   can show the current slide number / total (talk numbers: frames, as the
   presenter's header counts them), the build step and overlay step, the
   current slide's speaker notes, elapsed time, whether the screen is blanked,
   and send next / previous (`Space`/`←`: build-or-slide), next/previous slide
   (`↓`/`↑`), black screen toggle (`B`). Never `Esc`/end, goto or grid: the
   route takes only those five actions. The phone does not render slides in
   the clicker. Presenter identity crossing the API is an opaque random id per
   talk (minted when the presenter mounts, not derived from the path) plus the
   deck's leaf name — never its path. A step names the stop the phone saw
   (`from`), and the presenter honours it through `withFrom`/`applyNav`, so a
   double tap or a retry moves the talk one stop, not two. Only phones that may
   reach the deck's project (`files_scope`: the project is in the phone's
   catalog and project files are on) see it. Needs the desktop window
   (presenter); headless → empty list with `desktop_available: false`.
10. **Brand / i18n / untested:** every string through `src/lib/i18n`; no app
    name in code. The phone's pills are not `UntestedTag`: they are
    `isUntested("<id>") && <span className="untested">{t("mobile.outbox.untested")}</span>`
    (as `OutboxViewer`), with two rows in `src/lib/untested.ts`:
    `mobile.deck.editor` and `mobile.deck.clicker` (the registry test fails on
    a pill with no row and a row with no pill); a `docs/help/` paragraph for
    each (editor: `docs/help/mobile.md`; clicker:
    `docs/help/latex-and-presenter.md`). No new setting, so no `SEARCH_INDEX`
    row; no new Tauri command, so no `command_class` row.
11. **One sealed PDF frame, reused.** `markup/useSealedPdfFrame.ts` +
    `useFrameRenderQueue.ts` take any `url`/`size` of a `files/raw` PDF and
    need no markup state (`asks: []`). The stage asks it for the current page
    (and its neighbours) at stage width through `useFrameRenderQueue`'s
    `alive`/`pixelWidth`; the rail's thumbnails come from the frame's
    `snapshot` request (`askFrame({ type: "snapshot", id: nextCallId(), n,
    width: ~200 })`, lazily for the rows on screen, bitmaps closed when they
    scroll away) — the render queue draws one width only, so thumbnails never go
    through it. The frame element is mounted as `MarkupView` does
    (`<iframe sandbox="allow-scripts" src={pdfFrameUrl()}>`). Nothing in the
    frame protocol changes.

## Facts the steps rest on (checked in the code)

- **Routes:** `host.rs` (10.7k lines) registers files routes near
  `files/remarks` (~10200) and writes handlers inline. New handlers go in a
  submodule `host/decks.rs` (declared beside `mod board; mod markup_objects;`
  at the end of `host.rs`), which reaches the private helpers through
  `use super::*` as `host/markup_objects.rs` does: `authenticate`,
  `mutation_guard` (session + `exact_origin`), `files_scope`, `files_rel`,
  `files_error`, `api_error`, `deadline::local` / `spawn_blocking`. The pure
  logic (suffix check, asset resolution, CAS, in-place write) goes in
  `mobile_control/deck.rs` with no `HostState`, like `remarks.rs`, and builds
  without Tauri (the daemon compiles `mobile_control`; no `tauri`/`AppHandle`
  anywhere in it).
- **Listing flags:** `project_files_list` sets `answer["uploads"]` and
  `answer["remarks"]` near line 9275 (local side) and `false` on the host side;
  `decks` goes beside them the same way.
- **Request bodies:** every body parse goes through `request_body::parse_json`
  (one reviewed CodeQL line); the deck save must not call `serde_json::from_slice`
  itself. `parse_json::<serde_json::Value>` is allowed for open JSON as long as
  each field read is checked.
- **Relay:** `markup_questions` is *not* a relay example — that route answers
  from the sidecar's own state. A request that really goes to the window is
  `desktop_images` (`host.rs` ~7640): `admin::desktop_call(&desktop_socket,
  &DesktopRequest::…)`, `desktop_down(&response)` for "no window", an error
  mapper like `desktop_image_error`. The bridge delivers every
  `DesktopRequest` to the **main window only**
  (`emit_json_to(ClientId::main(), MOBILE_DESKTOP_EVENT)`,
  `commands/mobile_control.rs`), where `MobileBridgeHost.tsx` `handleRequest`
  (switch near line 3474) answers. A new kind touches: the two `DesktopRequest`
  / `DesktopResponse` enums and, in `impl DesktopRequest`, `request_id`,
  `response_timeout` (3 s), `desktop_timeout` (2 s) and `is_mutation`
  (`protocol.rs`); in `MobileBridgeHost.tsx` the request and response unions
  (~358/~402), the `handleRequest` case and `mutationDomain` (~3580).
  `MobileMutationList.test.ts` reads `is_mutation` from the Rust source and
  fails if the two lists differ, so both must change together.
- **Where the presenter runs:** one component, `DeckPresenter`, in two places:
  in the editor's tab (`DeckView`, main window) and in the speaker window
  (`DeckSpeakerApp`, its own webview). Only the main window mounts
  `MobileBridgeHost`. The presenter already talks to the audience window with
  global Tauri events (`emit` / `subscribeTauri(() => listen(...))`,
  `lib/viewers/deck/present.ts` constants such as `PRESENT_NAV`); a global
  `emit` reaches every window including the emitter's own, so one event design
  serves both places. The command path every key takes is
  `runRef.current(cmd)`; the audience window's keys already enter it through
  `onNav = (action) => runRef.current(navCommand(action, blankRef.current))`
  (`DeckPresenter.tsx`), which is exactly what a remote step should call.
- **Project identity in the window:** `DeckPresenterProps.scope` is the owning
  project's id (the id `mobileScope(projectId)` takes; `null` = root console,
  which never publishes). Publish `scope` and let the bridge handler compare it
  with the request's `project_id`; no path matching.
- **Phone reuse:** `mobile-web` already imports `src/lib/i18n` (`useT`),
  `src/lib/viewers/fileUtils`, `src/lib/paths`, so `sidecar.ts` (imports
  i18n, brand, fileUtils), `model.ts` (no imports), `shapes.ts`, `icons.ts` are
  free to import. `DeckObjectView.tsx` is free too (imports `useT`,
  `lib/paths`, `lib/viewers/deck/{fonts,icons,shapes}`, no Tauri) **but
  `fonts.ts` imports `pdf-lib` and `@pdf-lib/fontkit`**: so the deck editor is
  a lazy chunk (`lazy(() => import("./deck/DeckPhoneView"))` with a
  `Suspense`, like `ModelViewer` in `OutboxViewer.tsx`), never part of the
  phone's main bundle. `metrics={null}` is legal (CSS wrapping fallback);
  loading `TextMetrics` for the three standard families is optional polish.
  The desktop `.deck-object` rules live in `src/styles/stats-deck.css`, which
  the phone does not load: the phone's CSS needs its own few rules (selection
  outline, `deck-object-missing`) in a new `mobile-web/src/deck.css` imported
  from `DeckPhoneView`. `tsconfig.mobile.json` has `types: []`, so imported
  desktop files must type-check without `node`/Tauri globals.
- **No object factories or history helpers exist in `model.ts`:** `DeckView`
  builds new text/shape objects inline (`addText`, `addRect`), duplicates a
  slide inline (`duplicateSlide`), deletes inline (`deleteSlide`) and keeps its
  undo stack inline (`apply`, `COALESCE_MS` 600, `HISTORY_MAX` 400).
- **Hot uncommitted files (another session):** `DeckView.tsx`, `model.ts`,
  `src/lib/i18n/{en,de,es,fr,it}.ts`, `untested.ts`, `docs/filemap_frontend.md`,
  `docs/help/{latex-and-presenter,tabs-and-panels}.md`, `mobile-web/src/api.ts`.
  Agents work in worktrees from `develop`; the main agent resolves the merge.

## Steps

### Step 1 — contract: backend routes + phone API (agent A)

Files: new `src-tauri/src/services/mobile_control/deck.rs` (logic + tests) and
`host/decks.rs` (handlers); `host.rs` (route lines, `mod decks;`, listing flag);
`mod.rs` (`pub mod deck;`); `protocol.rs` (bridge kinds); `mobile-web/src/api.ts`;
`src/components/mobile/MobileBridgeHost.tsx` (unions, a stub handler returning
`{ status: "present_state", talks: [] }` / `not_presenting`, `mutationDomain`
entry, so the contract compiles; agent C fills it); the switch's help text
(decision 3).

1. Listing: `decks?: boolean` beside `uploads`/`remarks` (decision 4); `false`
   on the host side; `api.ts` `ProjectFileListing.decks?`.
2. `GET /api/v1/projects/{id}/files/deck?f=<token>` →
   `{ text, version, base: Entry|null, assets: { [src]: Entry } }` (the file's
   own leaf name is in the token's row the phone already has); errors
   `files_off`/`project_not_found` (from `files_scope`), `decks_off` (404),
   `file_not_found`, `unsupported` (not a deck name, 415), `file_too_large`
   (> 4 MiB, 413 — the phone then shows the text view). Off the executor
   (`spawn_blocking`). Asset resolution per decision 7; a text that does not
   parse as a JSON object still answers (`text` + no assets): the phone's
   `parseDeck` reports it.
3. `POST /api/v1/projects/{id}/files/deck?f=<token>&version=<hex>` with the
   **raw deck text as the body** (not a JSON envelope: a 4 MiB text would
   escape past any sane body limit and add a second parse). `mutation_guard`
   first, `DefaultBodyLimit::max(MAX_DECK + 1)`, `files_scope`,
   `decks_open` → `decks_off`, `uploads_open` → `uploads_off` (403),
   `uploads::accepts(parent)` → `uploads_off`; the body checked through
   `request_body::parse_json::<Value>` (object, numeric `version`, `slides`
   array → else `invalid` 400); write per decision 6. Answer `{ version, file }`
   (`file` = `files::entry` row, fresh token/size/modified). Errors as
   `remarks_error` maps them plus `file_changed` (409). `spawn_blocking`.
4. Clicker relay (decision 9; request/response kinds named after the existing
   ones): `GET /api/v1/projects/{id}/presenting` →
   `{ talks: [{ id, name, slide, total, step, steps, overlay?, overlays?, stop,
   notes, black, elapsedMs, paused }], desktop_available? }` and
   `POST /api/v1/projects/{id}/presenting/{talk}/step` body
   `{ action: "next"|"prev"|"next_slide"|"prev_slide"|"black", from?: number }`,
   relayed through two new kinds `DesktopRequest::PresentState { request_id,
   project_id }` and `PresentStep { request_id, project_id, talk, action, from }`
   (answers `DesktopResponse::PresentState { talks }` and `Seen`;
   `Error { code: "not_presenting" }` → 404). `project_id` is the raw id from
   `files_scope`; `talk` is validated (charset and length, as
   `desktop_images::valid_id`) before it is relayed. Timeouts 3 s / 2 s;
   `PresentState` is not a mutation, `PresentStep` is (domain `"present"` in
   `mutationDomain`, which also keeps a rapid sequence of taps in arrival
   order). The GET answers `{ talks: [] }` **without** relaying when
   `decks_open` is false (an idle project screen polls this). `desktop_down` →
   `{ talks: [], desktop_available: false }`; a step with no window → 503
   `desktop_unavailable`. `notes` is capped at 8 KiB and stripped of control
   characters by the window; the sidecar re-caps it. Nothing path-shaped.
5. Rust tests (cross-OS paths per AGENTS: `Path::join`, no `"a/b"` literals):
   in `deck.rs` — CAS accept/refuse, suffix refusal (incl. `.tabdeck.json` with
   an empty stem), hidden segment, symlink at the name and `..`/absolute/
   escaping asset refusal (gate symlink tests as the neighbours do), base not a
   PDF, cap, write leaves the old bytes on a forced failure, no temp file
   created; `decks_open` tri-state vs `Settings::deck_presenter()`. In
   `host/tests.rs` (fixture ~line 6577 writes `settings.json` with the switches)
   — `uploads` off, `decks` off, `file_changed`, listing flag; relay paths with
   the fake desktop socket the `desktop_images` tests use; the protocol
   round-trip tests in `protocol/tests.rs` for the two kinds. A vitest for the
   `api.ts` functions if a neighbour test pattern fits (`MobileRemarks.test.tsx`
   stubs `fetch`).
6. Filemap rows (`docs/filemap_backend.md`): `mobile_control/deck.rs`,
   `mobile_control/host/decks.rs`; one line in the `host.rs`/`protocol.rs` rows
   if they list routes.
7. Create `docs/phone_deck_handoff.md` with A's block.

Trim if over budget: keep the clicker routes' Rust tests to the protocol
round-trip and one relay test; do not skip the deck CAS/escape tests.

### Step 2 — phone deck editor (agent B, after step 1)

Files: new `mobile-web/src/components/deck/` (`DeckPhoneView.tsx` shell + head
+ save state, `useDeckDocument.ts` load/parse/save/CAS/autosave/hold,
`useDeckPages.ts` the frame + page bitmaps, `DeckPhoneStage.tsx`,
`DeckPhoneRail.tsx`, `deckTouch.ts` pure gesture → edit math,
`deckHistory.ts` pure undo stack, `DeckEditSheet.tsx` text/notes sheet),
`mobile-web/src/deck.css`; `OutboxViewer.tsx` dispatch; `FilesLibrary.tsx`
(pass the prop); `src/lib/viewers/deck/model.ts` (+ `DeckView.tsx`, 3 lines) for
the one extraction below; i18n; tests under `src/__tests__/mobile/`.

1. **Dispatch.** `OutboxViewer` gets `deck?: { editable: boolean }` and, for a
   file with `isDeckFile(file.name)` in a `{ files }` scope (not `on: "host"`),
   returns the lazy `DeckPhoneView` instead of the text view. Its hosts supply
   it from what they already know: `FilesLibrary` has the folder's `listing`;
   it passes `deck={!onHost && !searching && listing?.decks ? { editable:
   listing.uploads === true } : undefined}` beside the existing `markup`/
   `newTab` props (the viewer cannot see the listing itself — `MarkupView`
   re-lists the folder for its own flags; do not add a second listing fetch).
   Other hosts (favorites, the Focus banner's file row, search hits) pass
   nothing and keep the text view this round; note it in the handoff. Back goes
   through `useBackLayer` and flushes a pending save first. `useBackLayer(onClose,
   !(marking && canMarkHere) && !isPdf)` in `OutboxViewer` must also stand down
   for a deck (the deck view takes Back itself), as for a PDF.
2. **Load.** `useDeckDocument`: `GET files/deck`, `parseDeck(text, null)`;
   `error` → the text view's fallback with the message; `lossy` → read-only
   banner (`lossReason`); `deck.slides.length === 0` → "Open it on the desktop
   first" (read-only). Hold the raw `version` for CAS. The base PDF is the
   frame of decision 11 with `url = viewerFileUrl({ files: projectId }, row)`,
   `size = base.size`; assets as `<img src={url}>` through
   `DeckObjectView`'s `assetUrl`.
3. **Edit model.** Reuse `model.ts`: `updateSlide`, `insertSlide`,
   `removeSlides`, `moveSlides`, `addObject`, `updateObjects`, `removeObjects`,
   `moveObjects`, `duplicateObjects`, `raiseObjects`/`lowerObjects`,
   `blankSlide`, `newSlideId`/`newObjectId`/`newInterstitialId`. New text/shape
   objects and the slide duplicate copy `DeckView`'s inline defaults
   (`addText`, `addRect`, `duplicateSlide`) — put them in `model.ts` as pure
   helpers (`textObjectAt`, `shapeObjectAt`, `duplicateSlideOf`) **and** have
   `DeckView` call them (3 one-line swaps) so there is one definition; the
   same for the delete rule: extract `DeckView.deleteSlide`'s body (minus the
   confirm) as `removeSlideDurably(deck, slideId): Deck` in `model.ts` (detached
   + `skippedPrints`, decision 1) and call it from both. If the worktree's
   `DeckView.tsx` no longer matches (the other session's edits), leave
   `DeckView` alone, keep the helpers in `model.ts`, and say so in the handoff.
   Undo/redo: the desktop's inline history is not extractable cleanly; `deckHistory.ts`
   is the same idea in ~50 pure lines (snapshots, same-key edits within 600 ms
   coalesce, cap ~100), with a test. Say in the handoff that the two stacks are
   a known duplicate.
4. **Layout.** Portrait: stage on top (fit width), the rail as a horizontal
   thumbnail strip below, tools bar at the bottom; landscape/iPad: rail on the
   left. Stage = base bitmap on a `<canvas>` (as `MarkupView` draws pages) with
   the page box `slidePageBox(deck, slide)` and the objects as
   `DeckObjectView` over it.
5. **Gestures** (pointer events, `touch-action: none` on the stage; pure math
   in `deckTouch.ts`): tap selects (handles), drag moves, corner handle
   resizes, double-tap a text object opens the words sheet (`<textarea>`,
   keyboard inset as `MarkupNoteEditor` does via `markup/keyboardInset.ts`);
   ＋ adds text / rectangle at the centre; ⋯ on a selection → Duplicate /
   Delete / Bring forward / Send back; slide ⋯ in the rail → Duplicate / Move
   up / Move down / Delete / Skip in talk (`slide.skip`, one line); a Notes
   toggle with a `<textarea>` under the stage.
6. Save per decisions 5 and 8; read-only per decisions 2 and 8.
7. **Tests** (`src/__tests__/mobile/`, patterns of `MobileRemarks.test.tsx`: a
   stubbed `fetch`, the frame driven by `window.dispatchEvent(new MessageEvent
   ("message", { data, origin: "null", source: frame }))`): `deckTouch.ts`
   math; `useDeckDocument` CAS/hold/flush/no-write-without-edit with a fake
   API; lossy → read-only; byte-identical round trip; the dispatch picks the
   deck view only with `deck` given; `removeSlideDurably` (detached +
   `skippedPrints`); `deckHistory`.
8. Pill `isUntested("mobile.deck.editor")` + register row; i18n keys
   `mobile.deck.*` (English; the rest fall back); `docs/help/mobile.md`
   paragraph; filemap rows (`docs/filemap_frontend.md`, one per new file group).

**Cut list if over ~1.5 days, in this order:** icons (not in this round),
Bring forward/Send back, resize by corner (keep move + text edit + notes +
slide ops), thumbnails by `snapshot` (fall back to numbered tiles with the
slide's first text line), undo/redo coalescing (plain snapshots). Never cut:
CAS/hold, read-only paths, no-write-without-edit, delete-rule.

### Step 3 — clicker (agent C, after step 1, parallel with step 2)

Files: `src/components/embed/deck/DeckPresenter.tsx` + new
`presenter/useRemoteLink.ts`; new `src/stores/deckRemote.ts`;
`src/lib/viewers/deck/present.ts` (event names + payload types, beside
`PRESENT_NAV`); `MobileBridgeHost.tsx` handlers; phone
`mobile-web/src/components/deck/DeckClicker.tsx`, `PresentingCard.tsx`,
`usePresenting.ts`; the project screen
(`mobile-web/src/screens/Project.tsx`) and one line in `OutboxViewer.tsx`.

1. **Desktop, presenter side** (`useRemoteLink`, called from `DeckPresenter`
   beside `useAudienceLink`): mints the talk id once (`crypto.randomUUID()`),
   and `emit`s `DECK_REMOTE_STATE` — `{ talk, scope, name: basename(path),
   slide, total, step, steps, overlay, overlays, stop: at, notes, black,
   elapsedMs, paused, at: Date.now() }` — whenever any of those changes and as
   a 2 s heartbeat while mounted, and `{ talk, ended: true }` on unmount. Values
   come from what the presenter already computes: `talkFrame(deck,
   stop.slide)` (`pos + 1`, `total`, `step`/`steps` = the Beamer overlay page),
   `stop.step + 1` of `maxBuildStep(slide) + 1` (the build step), `at`
   (the stop index, the `from` the phone echoes), `blank !== null`,
   `clockElapsed(timer.clock, now)` / `clock.since === null` from
   `usePresenterClock`; notes = `slide.notes` capped at 8 KiB. `scope === null`
   publishes nothing. It listens (`subscribeTauri`/`useTauriListener`, never a
   bare `listen()`) for `DECK_REMOTE_CMD { talk, action, from }`, ignores other
   talk ids, and runs `onNav(withFrom(action, from))` for next/prev,
   `{ kind: "slide", delta: ±1 }` for next/prev slide and `{ kind: "blank",
   mode: "black" }` for black — the same `navCommand` path the keys and the
   audience window use, so build steps, a blanked screen swallowing the first
   next/prev, and the audience window stay in step. `emit` is `.catch(() =>
   undefined)` (a browser client has no event bus).
2. **Desktop, registry** (`stores/deckRemote.ts`, zustand): latest state per
   talk; a talk not refreshed for 6 s, or `ended`, is dropped (a presenter
   window killed by the WM sends no end). It listens in `MobileBridgeHost`
   only while `mobileHostOn`.
3. **Bridge handlers** (`MobileBridgeHost.tsx`, replacing A's stubs):
   `present_state` → the registry's talks whose `scope === request.project_id`
   and for which `mobileScope(project_id)?.project` holds, mapped to the wire
   shape (no `scope`, no path); `present_step` → unknown talk or wrong project →
   `{ status: "error", code: "not_presenting", … }`, else `emit(DECK_REMOTE_CMD)`
   and `{ status: "seen" }`.
4. **Phone** `DeckClicker` full screen — big Previous / Next halves, slide
   n / N with step dots (build and overlay), notes (scrollable, A−/A+ kept per
   phone in `localStorage`), elapsed time ticking locally between polls,
   Black toggle (shows "screen is black" and that the next tap only wakes it),
   next/prev slide; `usePresenting(projectId, intervalMs)` on
   `startVisiblePoll` (1 s while the clicker is open, stops when hidden); Screen
   Wake Lock while open; hardware keys (→/PageDown/Space next, ←/PageUp prev,
   B black) for a Bluetooth clicker; a step failure (`not_presenting`, 503)
   says so and stops. Entry points: a "Presenting <name> · Clicker" card on the
   project screen (`Project.tsx`: one mounted component `PresentingCard`
   beside the markup strip, polling at the screen's own
   `PROJECT_DETAIL_POLL` = 5 s via `startVisiblePoll`, nothing rendered for an
   empty list — the sidecar answers an off/idle poll without a desktop round
   trip) and a Clicker button in `DeckPhoneView`'s head when a talk's `name`
   equals the open deck's leaf: B leaves a `headExtra?: ReactNode` prop; C
   passes the button in the one `OutboxViewer.tsx` line that renders
   `DeckPhoneView` (the main agent resolves the merge if B's dispatch moved).
5. **Tests** (extend the style of `src/__tests__/deck/DeckPresenterSpeaker.test.tsx`):
   the presenter publishes on change and ends, obeys only its own talk id,
   a stale `from` moves nothing, a blanked screen wakes before it moves;
   the registry expires; the bridge handler's scope gate and `not_presenting`;
   the clicker's key mapping and polling stop on hide.
6. Pill `isUntested("mobile.deck.clicker")` + register row; i18n under
   `mobile.clicker.*`; `docs/help/latex-and-presenter.md` paragraph; filemap
   rows (`presenter/useRemoteLink.ts`, `stores/deckRemote.ts`, the clicker
   files).

Trim if over budget: skip A−/A+ and the Wake Lock (keep keys and Black); never
skip the stale-`from` and scope-gate tests.

### Verification

Gates per AGENTS for each step (`scripts/gates.sh`; the Rust changes also need
`npm run backend:stale` reported, and the phone bundle `npm run mobile:bundle`
only builds it). Never run live: the report gives click-through steps —
desktop: Experimental → deck presenter on, Mobile → Project files on and Phone
may add files on; phone: Files → a `.tabdeck.json` → edit a text, move a box,
add a slide note → desktop deck tab reloads with them; edit the same deck on
the desktop while the phone holds unsaved edits → phone shows the hold; turn
Phone may add files off → the deck opens read-only with the reason; desktop ▶
Present (both in the tab and in the speaker window) → phone project screen
card → Clicker → Next steps builds on the projector; double-tap Next moves one
stop. Since the running window's backend may not have the routes yet,
`backend:stale` says whether the phone's features will fail until a restart.

## Organisation

Shape: **contract first, then two parallel implementers, then one final
review** — the backend + API is the interface both UI halves depend on, and the
editor and the clicker touch disjoint files except the hot shared ones.

Five subagents in all (the user's bound), never more than two implementers at
once:

| # | Agent | Plan steps | Main files |
|---|-------|-----------|------------|
| 1 | Plan reviewer | this file | reads code, edits this plan |
| 2 | Implementer A | Step 1 | `mobile_control/deck.rs`, `host/decks.rs`, `host.rs`, `protocol.rs`, `api.ts`, `MobileBridgeHost.tsx` types |
| 3 | Implementer B | Step 2 | `mobile-web/src/components/deck/*`, `OutboxViewer.tsx`, `FilesLibrary.tsx`, `model.ts` helpers |
| 4 | Implementer C | Step 3 | `DeckPresenter.tsx`, `presenter/useRemoteLink.ts`, `stores/deckRemote.ts`, `MobileBridgeHost.tsx`, `DeckClicker.tsx`, `Project.tsx` |
| 5 | Final reviewer | all | whole range: integration, i18n, untested rows, filemaps, brand, privacy |

Dependency graph: 1 → 2 → {3, 4} → 5. Hot shared files (`src/lib/i18n/en.ts`,
`src/lib/untested.ts`, filemaps, `docs/help/`, `MobileBridgeHost.tsx`,
`OutboxViewer.tsx`): B and C each add their own contiguous block; the main agent
resolves the merge. B and C do not edit each other's new files.

Each implementer works in its own worktree reset to `develop`, commits green,
and appends to `docs/phone_deck_handoff.md`: shas, choices, gotchas, gate
result with test counts, "Flagged for user". The final reviewer reads the diff
range cold (not the handoffs' conclusions) and checks specifically: no path or
raw project id in any new response; the save cannot write any file but a deck;
the in-place write and CAS tests exist; `MobileMutationList.test.ts` passes;
the `uploads` help text no longer says nothing is overwritten; privacy-check
and brand-check pass.

## Open questions for the user

None blocking. For information: saving a deck from the phone overwrites an
existing file under the *Phone may add files to projects* switch, so that
switch's help text is reworded to say a deck can be saved over (decision 3); a
phone save is not in the desktop's upload log and has no Undo (git is the undo).
