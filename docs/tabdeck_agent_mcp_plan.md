# Deck tools for agents (an MCP lane)

Status: plan only (2026-12-20). Nothing implemented. The user chose "skill
now, MCP plan to docs"; the decisions below marked *open* are theirs.

## Why

An agent tab already works on a deck (`*.tabdeck.json`) by editing the JSON:
the `<slug>-deck` skill (`services/agent/deck_skill.rs`, written while the
`deck_presenter` experiment is on) walks it through, and the format lives in
`docs/help/latex-and-presenter.md`, sections "Writing speaker notes into the
deck file" and "Animations in the deck file". What a file edit cannot give the
agent:

1. **The verdict of the real parser.** `parseDeck` (`lib/viewers/deck/sidecar.ts`)
   repairs repeated ids, drops unknown kinds, images without `src`, icons
   without `icon`, and a deck that dropped something is not saved over. The
   skill's Python check covers ids and build gaps only.
2. **Slides ↔ pages.** Which slide shows which PDF page, the frames and steps
   from the build's `.nav` (`beamerNav.ts`), and the slides a never-opened deck
   is missing (`reconcile` in `sidecar.ts`). Today the skill sends the user to
   open the deck once.
3. **Sight of the result.** Where a box or arrow lands on the page. The skill
   falls back to `pdftoppm` on the bare page, which shows no layers and is not
   installed everywhere.

`docs/deck_video_interstitial_plan.md` § "An MCP for this?" reaches the same
conclusion from the video side: a read-only `deck_check`, later, serving GIFs,
images, fonts and videos alike.

## What exists and is reused

- **Lanes**: the MCP lanes in `services/mcp/` (help, markup, print, …), each a
  route on the window's listener, granted per tab by `root_mcp::grant_lanes`
  and named to the CLI at launch; `<slug>-mcp call` reaches them for CLIs with
  no MCP wiring. Copy the markup lane's shape (`markup_mcp.rs`): refusals as
  normal results with a fixed `category`, a per-tab budget, an audit ring that
  keeps tool and category, never the text.
- **Reading a deck file safely**: `mobile_control/deck.rs` (deck suffix only,
  no hidden segment, `MAX_DECK` cap, links refused, `version_of` = SHA-256 of
  the bytes). Its CAS `save` is the phone's.
- **Parser and model**: `parseDeck`, `serializeDeck`, `reconcile`,
  `emptyDeck`, `parseBeamerNav`: TypeScript, shared by the desktop and the
  phone.
- **Flattening a slide**: `exportDeck` (`lib/viewers/deck/export.ts`) draws a
  deck onto its PDF with pdf-lib from bytes alone, no DOM: text with the
  editor's own metrics, shapes and icons as path data. A one-slide export
  rasterised with pdf.js is a faithful picture of the slide.
- **Renderer round trips**: the print lane (print preview in the window) and
  markup questions (`markup_ask`, answered in the view) already hand a lane
  call to the window and wait for it.

## Tools (proposal)

Server `<slug>-deck`, route `/mcp/deck`. Every tool takes `deck`, a
project-relative path to a deck file, resolved under the folder
`projects.json` records.

| Tool | Answers | Runs in |
|---|---|---|
| `deck_list` | The project's decks: path, base PDF, slide count | Rust |
| `deck_read` | Per slide: index, id, page, frame and step (`.nav`), transition, `skip`, notes (first line), object ids with kind and build step, `after`; plus `version` | Renderer (parse + `.nav`), Rust reads the bytes |
| `deck_check` | What a load would repair or drop, missing asset files, clips that fail to decode, build gaps, slides past the PDF's last page, pages with no slide. Optional `text`: check a draft before writing it | Renderer |
| `deck_render` | A PNG of one slide (`slide`, optional `step`: objects with `build.step ≤ step`), long edge ≤ 1024 px | Renderer: one-slide `exportDeck` → pdf.js → PNG |
| `deck_fill` *(open, D3)* | Adds the missing one-slide-per-page entries, as opening the deck does | Renderer + Rust CAS write |

No general write tool in v1 (D3): the agent writes with its own file tools, as
the skill says, then calls `deck_check`. An open deck already handles an
outside change (reloads, or keeps unsaved edits and asks), so a lane write
would add surface without adding safety.

## Fixed decisions (mine, for the user to overturn)

- **Gated on the `deck_presenter` experiment**, like the skill: off, the lane
  is not granted, so no tab pays for five tool schemas it cannot use. A call
  that slips through answers category `off`.
- **One parser.** Checking and rendering run in the window's renderer, through
  the same `parseDeck`/`reconcile`/`exportDeck` the deck uses. No Rust port of
  `sidecar.ts`: two parsers would drift on exactly the edge cases `deck_check`
  exists to report.
- **Local project-agent tabs only**, like markup. A remote project's deck is
  `off` in v1 (its bytes live on the host; `exportDeck` takes bytes, so a
  later remote read is possible).
- **Bounded.** Deck files through `mobile_control/deck.rs`'s refusals (moved
  into a shared `services` helper rather than called from the phone module);
  assets through the project-confined `read_file_bytes_any`; PNG capped in
  bytes; renderer call time-limited (category `timeout`); budget per tab and
  hour (sixty reads/checks, twenty renders).

## Open decisions (the user's)

- **D1. A new lane, or tools on an existing one?** The video plan suggests the
  help or markup lane. Mine: a new `deck` lane. Help is read-only docs, served
  even by the headless host, and has no renderer; markup is about marks.
  Its own lane gives a clean experiment gate.
- **D2. Without a window.** A tab spawned by the headless Mobile host has no
  renderer. Options: refuse with `off` and say "open the app" (mine), or grant
  only `deck_list` there.
- **D3. Writes.** No write tool (mine), `deck_fill` only, or a CAS
  `deck_write` that refuses what `deck_check` would flag.
- **D4. Render scope.** Slide at a step (mine), or also the speaker view and
  an `after` clip's poster frame.

## Steps

1. Move the deck file refusals and `version_of` out of `mobile_control/deck.rs`
   into `services/deck_file.rs`; the phone module calls it. Tests move along.
2. Lane skeleton `services/mcp/deck_mcp.rs`: route, grant in `grant_lanes`
   behind the experiment, `tools/list`, budget, audit, categories; `deck_list`.
   `command_class` row if a Tauri command carries the renderer's answer.
3. Renderer bridge: one event out (request id, tool, deck bytes, assets read
   on demand), one command back with the answer; a pending map with timeout.
   Copy the print lane's pairing.
4. `deck_read` and `deck_check` in the renderer: a pure module over
   `parseDeck`/`reconcile`/`parseBeamerNav`, unit-tested with fixture decks
   (repairs, drops, missing files, page mismatch).
5. `deck_render`: one-slide export with a step filter, pdf.js raster, PNG as
   MCP image content; tests on the step filter and the size cap.
6. Skill update: `deck_skill.rs` steps 5 and 6 call `deck_render` and
   `deck_check` when the tools are there, and keep the fallbacks for CLIs
   without them. Its test already pins the help sections.
7. Help paragraph (agent tools for decks), `untested.ts` row,
   `filemap_backend.md` rows, `todo/group-v-presenter.md` manual boxes.

## Verification

- Unit: lane categories and budget; deck path refusals (link, hidden segment,
  wrong suffix, over cap); check fixtures; render step filter.
- Manual: in an agent tab with the experiment on, ask for an arrow beside a
  figure; the agent renders, adjusts, checks, and the open deck shows the
  arrow where the PNG did. With the experiment off: no lane, no skill.

## Risks

- **Renderer load.** A render rasterises a PDF page in the window; budget and
  one-at-a-time per tab keep a looping agent from stalling the UI.
- **Fidelity.** The export draws what the PDF export draws; a GIF shows its
  first frame, a video its poster. Say so in the tool description.
- **Stale `.nav`.** A page count mismatch makes every page its own slide
  (help, "Animations in the deck file"); `deck_read` reports the mismatch
  instead of guessing frames.
