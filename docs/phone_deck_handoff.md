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
