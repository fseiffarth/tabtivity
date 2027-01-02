# Markup objects

One project-wide object per marked file (`services::markups`, plan
`docs/markup_objects_plan.md`): its unsent and sent marks, the rounds that
went to agent tabs, the agents' ticks and the message draft. Every view
(desktop viewer, phone, browser client) and every agent tab of the project
(the markup MCP, `docs/context/markup_mcp.md`) reads the same object.

## Where and how it is stored

- `<state_dir>/sessions/<project key>/markups/<handle>.json`, owner-only
  (`storage::patch_private_json`): it names project paths. Never in the
  project folder — anything there is attacker-controlled.
- Handle `mk-` + 8 lowercase hex. `index.json` beside the objects maps the
  file's identity (`files:<rel>` / `outbox:<leaf>`) to its handle; creating
  an object goes through it, so two processes never make two objects for
  one file. An outbox copy of a project file (`tabtivity-send` recorded its
  source) is that file's object (`markups::identity`).
- Every write is one `patch_private_json` on the object's own file: a failed
  patch writes nothing, an unreadable file is an error and is never written
  over. `patch_json` holds one non-reentrant process lock: patches never nest.
- Bounds: 8 MiB serialised (`invalid_markup`), 200 open objects per project
  (`markups_full`), 12 rounds (the oldest not out go first), 5 000 ticks.
  Marks are stored as the views send them (unknown fields survive) but each
  must parse as a `markup::Mark` and its page pass `markup::check_page`; the
  sent side may hold 4× the unsent limits.

## Writes: page-level compare-and-swap

A view sends only what it changed, with the revision it last saw (`base`). A
page (unsent or sent) is taken when its own `rev ≤ base`, so two views
marking different pages never conflict; a stale page rejects the whole save
`conflict` and the view re-reads, rebases and saves again. The message,
log and counters carry their own revs the same way.

## Life

- Made by a view's first save, a Submit, or `markup_ask` on a file with no
  object (held open by the ask).
- Ends on **Finish** (`markups_finish`, the phone's `…/finish`), which also
  dismisses the asks still open on it in either process, or when it holds
  nothing — no mark
  on either side, no round out, no message draft — and no ask is open in
  this process (`end_if_empty`, called after a save, a round's settling, a
  dismissed or withdrawn ask, a swept session).
- An ended object stays as a tombstone (`ended: true`) for 10 minutes so a
  late writer gets `markup_not_found` rather than recreating it; `list`
  removes it after that. A stale index entry pointing at a tombstone is
  filed out by the next `ensure`.

## Rounds and undo

A desktop Submit (`commands/pdf_markup.rs` `submit_recorded`) makes the
object first so the prompt names its handle, bakes, then records the round
— `listing` (the prompt's mark lines, for `markup_read`), `marked`, `mode`,
`undo`, `target` and, for an `apply` round, the server-only `owner` its
snapshot was taken under — with the view's layer change in one write. A view
that sends no change (an old bundle) has the request's pages moved to the
sent side instead (`record_legacy_submit`). The phone's Submit
(`mobile_control/host.rs` `submit_recorded`) does the same with origin
`phone`, its tab's schedule target and the phone owner. Undo looks the undo id up among
the project's rounds (`round_by_undo`) and calls `markup_rounds` with that
owner, so any view of the project undoes a round; success sets it `undone`.
`client_view` strips `owner` from everything a client reads.

## Events

The service rings one change hook per accepted write, with the project id.
The window emits `markups-changed { projectId }`
(`commands::markup_mcp::install_change_hook`); the Mobile host sends
`Notice::Markup`, which pokes the window (`commands::root_mcp`
`markup_mcp_changes`), and the window's bridge (`emitMarkupChanged`) rings
both `markup-mcp-changed` and `markups-changed {}` — no project id, so every
project's views re-read. No content rides the event; views re-read.

## The phone (plan §2.5, `mobile_control/host/markup_objects.rs`)

- The host answers every object route from the files itself, window open or
  not. Its view types (`PhoneSummary`, `PhoneObject`, `PhoneAsk`) are the only
  shapes that cross: no path, raw project id, `target`, `listing`, `marked`,
  `owner` or tick `by`; a round's and an ask's tab is the public tab id the
  phone's catalog has for that schedule target, or null. `file` is the files
  drawer's sealed row (drawer open, a project file), `outbox` the stamped
  leaf of an outbox copy's markup.
- Open asks: this process's (`markup_mcp::list*`) merged with the window's,
  read by `DesktopRequest::MarkupAsks`, which the window's bridge answers in
  Rust (`commands::mobile_control::handle_desktop_stream` →
  `markup_mcp::own_asks`), never the webview. A server daemon has no window
  and asks none. Answering or dismissing goes to the asking tab's process
  (`markup_call`).
- The old tab-scoped routes (`…/tabs/{id}/markup/questions|answer|dismiss`)
  are adapters (decision 13): the list is read from the objects and both
  processes' asks; an answer or a dismissal still goes by the route's tab, and
  an open ask another tab made, held by either process, is `409 gone` before
  anything is forwarded (`not_this_tabs`; `markup_here` and the window's
  bridge check the same again).
- File rows: the files listing and both outbox listings mark a file with an
  object `markup: "open"`, or `"needs"` while a question or ticked marks wait.

## Text documents (kind `text`)

A Markdown or HTML file, marked on its rendered page (desktop only). The
format has no pages, so the viewer makes them:

- While marking, the page is laid out 800 CSS px wide and cut into sheets of
  1100 (`embed/pdf/markupSheets.ts`); a sheet is the object's page. Zoom is a
  CSS transform of that layout, never a reflow, so a mark keeps its words on
  every screen. An edit of the file can still move words away from old marks,
  as a rebuilt PDF's do.
- Every sheet counts as full height, the last too: a page's `size` is stored
  with its first mark, and a document that grows would else put later marks
  outside it (`invalid_markup`).
- The cuts never move to fit the text: marks are stored by sheet and would
  shift with them. So a line over a cut has its words on both sheets, the Mark
  text tool puts each part of a mark on its own sheet (`markupEdges.ts`), and
  the cut is drawn on the page.
- The words under a mark come from the layout (`measureSheets`), the picture is
  drawn from the same measurements (`sheetPicture`), not a screenshot: no
  webview API gives one of an element. The prompt says so (`TEXT_LINE`).
- `SheetMarkup.tsx` is the whole host (contract in its header); `MarkdownView`
  and `HtmlMarkup` only give it their document and its measurements.
- `mobile_control/markup_text.rs` decides what is one: the name's extension
  *and* NUL-free UTF-8 of at most 4 MiB. It bakes no marked copy and takes no
  `picturePng`; the default instructions have their own wording, since the file
  is its own source. An `apply` round's snapshot keeps the file's bytes even
  where git ignores it, an outbox copy's too.

## Known limits

- Rounds do not go `out → done` on session death; a view sets `done` when it
  sees the target tab finish its turn (`markups_round_state`).
- Asks live in the memory of the process that spawned the asking tab. An
  empty object ends on ask-close only when this process holds no other ask;
  the other process's asks are not seen there.
- `DesktopRequest::MarkupQuestions` (and the window's `markupQuestionsFor`,
  `listTabMarkupTicks`) is no longer sent by the host; kept for one release.
