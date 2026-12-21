# Deck: a video between two slides

Status: implemented in a worktree, not yet live-verified (2026-12-20; see
`docs/deck_video_interstitial_handoff.md`). Decisions 4 (revised), 5 and 7 were confirmed by
the user the same day.

## Why

The deck plays an animation between two slides only as a GIF
(`Slide.after`, an `Interstitial`, decoded by `embed/deck/gifPlayback.ts`).
A clip from a screen recording, a simulation or a training run is usually an
MP4 or WebM. Today the author has to convert it to a GIF, and the GIF hits the
per-clip memory budget (`INTERSTITIAL_PIXEL_BUDGET`: every frame is a full
RGBA bitmap) as soon as it is long or full HD. A video plays from its
compressed bytes, so length and size stop mattering.

HTML animations are out of scope (see the end).

## What exists and is reused

- **Model:** `Interstitial` in `src/lib/viewers/deck/model.ts:280` (`src`, `fit`,
  `background`, `advance` = manual / end / end-after, `poster`), one per slide
  in `Slide.after`. `sequence` already makes it one stop of its own
  (`{ kind: "interstitial" }`, `model.ts:1092`).
- **Parse/save:** `normalizeInterstitial` in `src/lib/viewers/deck/sidecar.ts:361`.
  The phone editor uses the same `parseDeck`/`serializeDeck`
  (`mobile-web/src/components/deck/useDeckDocument.ts:15`), so a new field
  round-trips there for free.
- **Loading:** `useDeckGifs` in `embed/deck/deckAssets.ts:188` reads
  `resolveRel(dirOf(deck), src)` through `readFileBytes(…, scope)`, which is
  confined to the project (`commands/fs.rs` `read_file_bytes_any`, cap
  `MAX_BINARY_VIEW_BYTES` = 256 MiB, remote projects over SFTP). Keys by
  `id:src` (`gifKey`), remembers failures, frees clips no longer in the deck.
- **Playing:** `InterstitialView` in `embed/deck/DeckSlideView.tsx:230` (loop
  count, `drivesAdvance`: only the presenter window advances the talk),
  mounted by `PresentedStop.tsx:173` in the speaker window, the audience window
  and Animate's ▶ Play (`DeckAnimatePlayer.tsx`, `PLAY_GIF_MS` for a manual
  clip).
- **Poster:** `posterPng` (`gifPlayback.ts:164`) feeds the rail thumbnail and
  the PDF export (`export.ts:201`, one still page per interstitial).
- **Video in the webview:** `MediaView.tsx` plays a blob URL from
  `readFileBytes` in a `<video>` (`MIME_BY_EXT`, `onError` →
  `mediaView.playbackFailed`). CSP already allows `media-src 'self' blob:`
  (`src-tauri/tauri.conf.json`). On Linux, WebKitGTK decodes through
  GStreamer; `services::webkit_video` demotes GPU decoders when the page paints
  in software (commit 8a1f3361, never confirmed live). A custom URI scheme
  cannot feed `<video>` on WebKitGTK unless listed in
  `WEBKIT_GST_ALLOWED_URI_PROTOCOLS`, so v1 stays on blob URLs.

## Fixed decisions (4, 5, 7 the user's, 2026-12-20; the rest mine)

1. **No new kind field; the file extension decides.** `src` ending in
   `.mp4`, `.m4v`, `.webm`, `.mov`, `.mkv` or `.ogv` is a video, anything else
   stays a GIF. An older build keeps `src`, `fit`, `background`, `advance` and
   `poster` of such an entry when it saves, so the deck survives a round trip
   through it; that build shows "Loading animation…" for the video instead of
   breaking. `DECK_VERSION` stays 1.
2. **`poster` means milliseconds into the clip for a video** (a frame index
   for a GIF, as now). Still an integer, so an older build's
   `Math.round` keeps it.
3. **New optional fields, video only:** `start` and `end` (ms, a trim), and
   `sound` (bool, default false). An older build drops them when it saves:
   the trim and the sound switch are lost, the clip is kept. Accepted, noted
   in the help text.
4. **Sound (the user's, revised the same day): off by default, the speaker
   turns it on.** Every video plays silent unless sound is switched on, in
   two ways: per clip in the editor (`sound: true`, Animate's **Play sound**),
   and live during the talk (**M**, or a speaker-icon button in the presenter
   bar shown only while a video stop is on screen), which toggles the sound
   of the clip now playing for this talk only, without editing the deck.
   When on, only the audience window plays it; the speaker window's copy is
   always muted (two copies would echo). A talk without an audience window
   (windowed or single screen) plays the sound in the speaker window. The
   live toggle reaches the audience window over the existing talk link
   (`useAudienceLink`), like navigation.
5. **Size (the user's):** v1 reads the whole file into a blob, as
   the media viewer does, up to the existing 256 MiB. Each window loads its
   own copy, so a clip costs about twice its size while loaded. Clips load
   only near their stop (decision 6), not at deck open. Streaming from disk
   (a URI scheme in `WEBKIT_GST_ALLOWED_URI_PROTOCOLS` with range support) is
   a later step, only if real decks hit the cap.
6. **Load window:** a video loads when its stop is one stop away (the slide
   before it, or the slide after when going back) and is freed two stops
   later. The editor loads a clip only to pick its poster and for ▶ Play.
   GIFs keep today's load-at-open.
7. **When a video cannot play (the user's):** the stop shows the poster
   still saved as a PNG in the deck's own folder (written when the author
   picks or changes the poster, at a path derived from the interstitial id,
   so no new JSON field), or, without one, a plain card with the file's name
   on the clip's background colour. The talk never stops on it:
   an `end`/`end-after` clip that fails advances after 3 s, a manual one waits
   for the click as usual. The editor marks such a clip in the rail and in
   Animate ("This video can't play on this computer: try MP4 with H.264").
8. **Recommended format, stated in the UI and help:** MP4 with H.264 video
   and AAC sound plays on Linux (needs GStreamer's `gst-libav`), Windows and
   macOS. WebM (VP9) is the second choice.

## Steps

1. **Model + parse** (`model.ts`, `sidecar.ts`).
   `isVideoInterstitial(a)` by extension (shared list with `MediaView`'s
   `VIDEO_EXTS`, moved to `src/lib/viewers/fileUtils.ts` or a small
   `mediaKinds.ts`); `start`/`end`/`sound` on `Interstitial`, normalized
   (`end > start`, both ≥ 0, `sound` boolean, default false); `poster` doc comment says what
   it means per kind. Tests in `src/__tests__/deck/DeckModel.test.ts`: a video
   entry round-trips; an entry with the new fields keeps the old ones.
2. **Loading** (`deckAssets.ts`). `useDeckVideos(interstitials, path, scope,
   near)`: blob URLs with the MIME from the extension, keyed by `gifKey`,
   failures remembered, URLs revoked when they leave the window of decision 6
   and at unmount. `useDeckGifs` skips video entries. `useSeededDeck` and
   `DeckView` pass the current stop so the hook knows what is near.
3. **Playing** (`DeckSlideView.tsx`). `InterstitialView` grows a video branch
   (or a sibling `VideoInterstitialView` chosen by `PresentedStop`): a
   `<video>` with `object-fit` from `fit`, the background colour behind,
   `playsInline`, no controls, `currentTime = start`, stop at `end`, loop
   count and `drivesAdvance` exactly as the GIF path (the mirroring copy loops,
   only the owner ends the stop). Sound per decision 4: muted unless the
   clip's `sound` or the live toggle says otherwise, and the speaker window's
   copy always muted when an audience window is open. Seek back to `start`
   when the stop is re-entered. The failure card of decision 7. Animate's
   ▶ Play: a manual clip plays `PLAY_GIF_MS` (rename to `PLAY_CLIP_MS`), an
   `end` clip its trimmed length, with sound only if the clip's `sound` is on.
4. **Poster** (`gifPlayback.ts` → a shared `posterOf(interstitial, …)`). For a
   video: seek to `poster` ms, draw to a canvas, PNG. Feeds the rail
   thumbnail (`DeckView.tsx:1975` marker) and the export (`DeckView.tsx:940`,
   `export.ts:201` unchanged). Per decision 7 the PNG is also written to the
   deck's own folder next to the TeX figure PNGs (a `figureFile`-style helper
   in `deckAssets.ts`, `<id>-poster.png`), only when the author picks or
   changes the poster, never on load; the failure card and the export read it
   when the video will not decode.
5. **Editor** (`DeckAnimate.tsx`). "Add a GIF…" becomes "Add a GIF or
   video…" (`deckAnimate.addGifBtn`, filter gains the video extensions); for a
   video: a poster scrubber (seconds), Trim start/end, **Play sound** (off by
   default). Replacing a clip
   keeps its id (as `pickGif` does). The rail marker reads "A video plays after
   this slide". The `UntestedTag` pill (`deckPresenter.videoInterstitial`) on
   the button and a row in `src/lib/untested.ts`.
6. **Presenter details.** The live sound toggle of decision 4:
   `presenterKey` (`presenter/presenterLogic.ts`) maps `m`/`M` to
   `{ kind: "toggle", what: "sound" }` (free today; `b`/`w` are blank keys in
   `present.ts`), a button in `PresenterBar`, a line in `PresenterHelp`, and a
   `sound` message on the audience link. The toggle is per stop and resets
   when the talk leaves the clip. `PresenterNotes.tsx:67` already says
   "animation" for an interstitial stop; add the clip's remaining time and a
   "sound on/off" mark for a video. Test in
   `DeckPresenterSpeaker.test.tsx`: M on a video stop unmutes the audience
   copy only; M elsewhere does nothing. The
   phone clicker needs nothing (it sees an interstitial stop). The pane sleep
   hold does not apply (talk windows are not panes). Laser/marker over an
   interstitial stays as now (`PresentationOverlay.tsx:56`).
7. **Text.** New keys in `src/lib/i18n/en.ts` (and the other dictionaries'
   fallback as usual). `docs/help/latex-and-presenter.md`: the presenter
   bullet ("Animation after this slide plays a GIF or a video") and the
   deck-file section's `after` paragraph (video extensions, `start`/`end`/
   `sound`, `poster` in ms, recommended format, older builds drop trim and
   sound), plus **M** in the presenter's shortcut list.

## Verification

- Gates per AGENTS.md (`scripts/gates-job.sh start` / `wait`).
- Unit: parse/round-trip (step 1); load window add/free and failure memory
  (step 2, fake `readFileBytes`); `drivesAdvance` with a fake video element:
  an `end` clip advances once in two-window mode (the V #95 case, extended
  from `DeckOverlayFrames.test.tsx`).
- Live, for the user (never started by an agent): a deck with an MP4 (H.264,
  sound) and a WebM after two slides; present with the audience window on a
  second screen: plays silent; M (and the bar button) turns sound on from the
  audience window only; a clip with Play sound starts with sound; manual loops,
  `end` moves on once, ← back re-enters at the start; a broken file shows the
  card and the talk goes on; export shows the poster pages. Per platform:
  Linux (X11), Linux (Wayland), Windows, macOS. Linux AppImage separately (no
  bundled GStreamer plugins).

## Risks

- **Linux codecs.** Whether H.264 plays depends on the user's GStreamer
  plugins; the AppImage bundles none. The preflight mark (decision 7) is the
  answer; the media viewer's "plays, no picture" fix was never confirmed live,
  so test that first.
- **Memory.** Two blobs per loaded clip (decision 5). The load window keeps at
  most two clips per window.
- **Untrusted files.** The deck JSON and the video come from the project.
  The path stays confined by `read_file_bytes`; decoding a hostile file is the
  same exposure as opening it in the media viewer, but a deck decodes clips
  without a click (poster, ▶ Play). Decoding only in the user's own
  deck/talk windows, never in the background, keeps it to deck open.

## Out of scope

- **HTML/JS animations** between slides: would need a sandboxed frame for
  project content (attacker-controlled by AGENTS.md), no script access to the
  app, and an offline guarantee. Its own plan, if wanted.
- **A video placed on a slide** (an object with a build step), PowerPoint's
  other mode: reuses steps 2–4 later.
- **Phone playback** of the clip in the phone's deck editor.

## An MCP for this?

Not for v1. An agent already writes `after` into the `.tabdeck.json` (the
format is documented in `docs/help/latex-and-presenter.md`) and an open deck
reloads it within seconds; step 7 documents the video fields there. What a
file edit cannot tell the agent is whether the clip plays on this computer
and what the load repaired. If agents start building decks often, the useful
tool is one read-only `deck_check` on an existing MCP lane (help or markup):
parse the deck, list repairs, missing files and clips that fail to decode.
That serves GIFs, images and fonts too, so it is a separate, later plan.

## Organisation

Two subagents, sequential (the user's number, 2026-12-20): the steps are one
coupled chain through the deck's model → loading → playing → editor, so one
implementer does all of them in one worktree, then one reviewer covers the
whole range. The main agent lands by cherry-pick onto `develop`.

| Agent | Plan steps | Files (main ones) |
|---|---|---|
| Implementer | 1–7, one commit per step (small neighbours may share one) | `lib/viewers/deck/model.ts`, `sidecar.ts`, `embed/deck/deckAssets.ts`, `DeckSlideView.tsx`, `PresentedStop.tsx`, `gifPlayback.ts`, `DeckAnimate.tsx`, `DeckAnimatePlayer.tsx`, `DeckView.tsx`, `presenter/*`, `useAudienceLink`, i18n, `untested.ts`, help doc, filemap rows |
| Reviewer | whole range | bugs only, each with a regression test; design doubts → handoff "Flagged for user" |

Handoff: `docs/deck_video_interstitial_handoff.md` (created by the
implementer, appended by the reviewer): shas per step, choices, gotchas,
gate status with test counts, "Flagged for user".
