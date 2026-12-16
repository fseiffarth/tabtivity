# Markup objects — one project-wide object per marked file

Status: plan, being implemented (2026-12-16). Handoff: `docs/markup_objects_handoff.md`.

## Why

A file's markup is spread over places that do not know each other:

| What | Where it lives today | What goes wrong |
|---|---|---|
| The marks (unsent + sent + round log) | desktop: the window's IndexedDB, key project + absolute path; phone: each phone's own IndexedDB, key `files:<token>` / `outbox:<leaf>` | marks drawn on one device do not exist on the other; an outbox copy is "adopted" into the project file's layer by a special path |
| The round (pill, past rounds, undo id, target tab) | the open view's React state | closing the viewer forgets which tab works on the marks and its Undo |
| Questions (`markup_ask`) | process memory, keyed by (project, target tab), one per tab | a view shows only its target tab's card; other tabs' asks need `askWaiting` / `askElsewhere` / **Show its questions** |
| Ticks (`markup_done`) | process memory per target tab, two stores (window, Mobile host) merged over the admin socket | the phone reads only its own tab's; a restart forgets them |
| Who may mark | a per-window claim with takeover (`claimMarkup` / `takeMarkup`) | exists only because two panes would overwrite one IndexedDB record |
| The way back from the agent tab | `stores/viewers/markupLinks.ts`, memory | gone when the viewer unmounts |
| The phone's list of marked files | phone-only cards (`filesPlace.ts` `keepMarkupTab`, `markup/recoverCards.ts`) | knows nothing the desktop did |
| What an agent knows | only the prompt a Submit typed into one tab | no other tab can see or work on a markup |

The fix is one thing with one identity: when marks are added to a file, the
file gets a **markup object** that belongs to the project, lives until it is
finished, and is what every view and every agent tab addresses.

## Fixed decisions

Asked of the user on 2026-12-16 (AskUserQuestion); reviewers do not undo these.

1. **The object holds everything, for all devices.** Marks (unsent and sent),
   the round log, the message draft, rounds, ticks. Desktop and phone read and
   write the same object; the desktop's IndexedDB layer and the phone's
   per-device layer go away (old records are adopted once, §7).
2. **Submit still goes to one agent tab; the object is open to all.** The
   prompt names the markup's handle. Every agent tab of the project can list
   the open markups, read one, ask about it and tick its marks. Questions and
   ticks hang on the markup, not on a tab.
3. **Finishing:** a **Finish** action (confirm says how many marks go), and
   the object ends on its own once it has no mark on either side, no open
   question and no round still out. Nothing is removed without the user's tap.
4. **Seeing them:** a marker on each file with an open markup (desktop Files
   tree, phone file rows) and one **Markups** list per project (desktop: the
   cockpit's Needs-you rail; phone: project drawer row, §6).
5. **Phone navigation through markup objects is designed for ease** (user,
   2026-12-16): §6 is a requirement, not a nice-to-have.

Decided here (routine, recorded so nobody re-decides them):

6. **Stored in Tabtivity's state, never in the project folder:**
   `<state_dir>/sessions/<project key>/markups/<id>.json` (the per-project
   session dir, `storage.rs` beside `sessions_root`). A project folder is
   attacker-controlled and agent-writable; marks are the user's instructions.
   On disk, so the window, the Mobile host and a server daemon share one
   store through `storage::patch_json`'s file lock — the two-process merge
   for ticks disappears.
7. **Agents never write marks and never finish a markup.** They list, read,
   ask and tick. Unsent marks are readable but worded as a draft the agent
   must not act on unless the user says so.
8. **Asks stay in memory** (they are bound to a live session: the answer is a
   prompt typed into the asking tab), re-keyed by markup id. Ticks and rounds
   are persisted in the object.
9. **No claims.** Two views of one file (two panes, desktop + phone) are two
   writers of one object, kept apart by revisions (§2.3), and each takes the
   other's changes live. `claimMarkup` / `takeMarkup` / `releaseMarkup` /
   `markupHolder` and the gate's `claimed` state are deleted.
10. **Only the agent's layer becomes an object.** The phone's Annotate
    (`#remarks`) and Black out (`#redact`) layers stay local and untouched.
11. **Mark up needs a file the backend can name:** a file under the
    `projects.json` root (or the outbox). A viewer on a file outside it gets
    `outside_project` at the first save and says so (existing reason key).
12. **Undo history is a view-local cache**, not part of the object: the
    existing IndexedDB store keeps `{ rev, past }` under `markup:<id>`; it is
    used only when `rev` equals the object's. A foreign change clears it.
13. **Old phone bundles keep working read-only-ish:** the tab-scoped routes
    (`…/tabs/{id}/markup`, `…/markup/questions|answer|dismiss`) stay as thin
    adapters over the objects.

## 1. The object

Identity: `(project id, file)` where `file` is `markup::ResolvedSource` —
`Files(<project-relative path>)` or `Outbox(<leaf>)`. An outbox copy that
records the project file it was sent from (`.<leaf>.src`, `outbox.rs`) and
whose source still exists resolves to that file's object (what the phone's
`file_row` path and `same_file` already mean). At most one open object per
identity; at most `MAX_OPEN` = 200 per project (`markups_full`).

Handle: `mk-` + 8 lowercase hex, random. It is what agents, the phone and the
desktop name. It is not a path and may cross the browser API.

JSON (camelCase, `v: 1`). Marks are stored as opaque JSON values and
*validated* by deserialising through `mobile_control::markup::Mark` plus the
existing bounds (`LIMITS` unsent, `SENT_LIMITS` sent, `MAX_COMMENT`,
`MAX_PAGE_TEXT`), so a field a newer view adds survives a round trip.

```
MarkupObject {
  v: 1, id, kind: "pdf" | "image",
  file: { files: string } | { outbox: string },
  created, updated,                       // RFC 3339
  rev: number,                            // +1 on every accepted write
  fingerprint: { size, modified } | null, // the file the marks were drawn on
  pages:  { [n]: { rev, size: [w, h], marks: Mark[] } },          // unsent
  sent: { pages: { [n]: { rev, size, marks } }, rounds: number,
          log: WireRound[], logRev: number },
  message: string, messageRev: number,    // the unsent message draft
  rounds: Round[],                        // newest last, at most 12
  ticks: { round, page, mark, by, at }[], // at most 5000, oldest dropped
}
WireRound { id, pages: { [n]: MarkRef[] }, words?: { [n]: (string | null)[] } }
MarkRef   = { at: number }      // index into sent.pages[n].marks (same mark)
          | { mark: Mark }      // a logged mark no longer on the sent side
Round { id, at, target: <scheduleTargetId> | null, origin: "desktop" | "phone",
        mode: "apply" | "list", undo: string | null, noUndo: string | null,
        marked: <project-relative inbox path> | null,
        listing: string,        // the prompt's mark lines, for markup_read
        state: "out" | "done" | "undone" }
```

Server-only on a Round, never sent to any client: `owner` (the
`markup_rounds::Owner` its undo snapshot was taken under).

### 1.1 Life

- **Born** at the first accepted save with `base: null` (the first mark), or
  when an agent asks about a file that has none (§4; held open by the ask).
- **Ends** (file deleted, its asks dismissed, change event) when the user
  presses Finish, or after a write/ask-close leaves it with no mark on either
  side, no open ask and no round in state `out`.
- A round goes `out → done` when a view sees its target tab finish the turn
  (the edge on which views already call `pdf_markup_undo_settle`), or when the
  target session dies (`markup_mcp::sweep`); `→ undone` after a successful
  Undo.
- A missing file does not end it: it is listed as "file missing" until
  finished. A rename is not followed in v1 (listed under Known limits).

### 1.2 Writes: page-level compare-and-swap

A write names the revision the writer last saw (`base`) and only what it
changed. It is accepted iff every piece it names was not written since
`base`: each named unsent page's `rev ≤ base`, each named sent page's
`rev ≤ base`, `logRev ≤ base` when it sends `log`/`sentRounds`,
`messageRev ≤ base` when it sends `message`. Accepted: `rev += 1`, the named
pieces are stamped with the new `rev`. Otherwise the wire code `conflict`
and nothing changes. Two devices on different pages never conflict.

```
MarkupChange {
  kind?, fingerprint?,
  pages?:     { [n]: { size, marks } | null },   // null removes the page
  sentPages?: { [n]: { size, marks } | null },
  sentRounds?: number, log?: WireRound[],
  message?: string,
}
```

## 2. Backend (`src-tauri/`)

### 2.1 `services/markups.rs` (new, AppHandle-free)

`open_dir(state_dir, project)`, `list`, `find(project, &ResolvedSource)`,
`get(project, id)`, `save(project, &ResolvedSource, base, change) ->
Saved { id, rev, ended }`, `record_round`, `set_round_state`, `add_ticks`,
`finish`, `summary(&MarkupObject) -> Summary`, `end_if_empty`,
`set_change_hook` (as `markup_mcp`'s). Every read-modify-write through
`storage::patch_json` on the object's own file (never
`read_json(..).unwrap_or_default()` + write). Every entry point takes an
explicit state dir (unit-testable, and the daemon passes its own). Reserved
scopes refused through `storage::is_reserved_scope`. An unreadable object
file is an error for that object, never an empty object written over it.
Object files are owner-only (`patch_private_json`): they name project paths.
Size cap 8 MiB serialised per object (`invalid_markup` past it).

### 2.2 Window commands (`commands/markups.rs`, new)

All `#[cfg_attr(feature = "desktop", tauri::command)]`, `async` over a
`*_blocking` body, project root from `projects.json`, remote projects
refused, the path proved exactly as `pdf_markup_submit` proves it
(`markup::resolve_local_source`). Each gets a `services::command_class` row
(the class `markup_mcp_list` has) and `commandClasses.ts` is regenerated.

| Command | Args | Answer |
|---|---|---|
| `markups_list` | `{ projectId }` | `MarkupSummary[]` |
| `markups_read` | `{ projectId, path }` or `{ projectId, id }` | `MarkupObject \| null` |
| `markups_save` | `{ projectId, path, base: number \| null, change }` | `{ id, rev, ended }`; rejects `conflict`, `markups_full`, `invalid_markup`, or a resolve code |
| `markups_finish` | `{ projectId, id }` | `null` |
| `markups_round_state` | `{ projectId, id, round, state: "done" \| "undone" }` | `{ rev, ended }` |

`MarkupSummary { id, kind, file: <project-relative display path>, fileName,
missing: boolean, rev, updated, unsent, sent, ticked, asks,
rounds: [{ id, at, target, state, mode }] }` — `ticked` counts ticks that
still match a logged round; `asks` the open asks in this process and the
peer's.

Event: **`markups-changed`** `{ projectId }` to every window (the service's
change hook; the Mobile host's writes arrive through the existing
`Notice::Markup` → `poke_desktop(["markup"])` → `emitMarkupChanged`, which now
also emits `markups-changed`). Views re-read; the payload carries no content.

### 2.3 Submit records the round

`pdf_markup_submit` and the phone's `POST /api/v1/tabs/{tab}/markup` gain
`markup: { base, change }`: the layer as it is after the Submit (the view's
`markSentSnapshot`). After a successful bake the backend, in one patch,
appends the `Round` (with `listing` = the prompt's mark lines, `marked`,
`undo`, `owner`, `target`) and applies `change`. If that patch conflicts the
round is still recorded and the answer says `markup: { id, rev, saved: false }`
— the view re-reads and saves again. The prompt's first lines name the
handle: the markup `mk-…`, the file, the round id, and that `markup_read`
shows it again (worded in `mobile_control/markup.rs` beside `tick_line`).
A Submit with no `markup` field (old phone bundle) creates/updates the
object from the request's pages on the backend side (marks → sent).

**Contract addition (D1, flagged):** the window queues the Submit's prompt
itself, so `pdf_markup_submit` also takes `target: <scheduleTargetId>` — the
tab the view queues the prompt for — and records it as the round's `target`
(absent: `null`). The phone's route knows its tab from the path.

Undo (`pdf_markup_undo_settle|preview|undo`, phone `…/markup/undo/…`): an
undo id recorded on a round of a markup of project P may be used by any view
of P; the backend calls `markup_rounds` with the round's stored `owner`.

> **R1 contract additions (flagged).** `pdf_markup_submit` also takes
> `target` (the schedule target id of the tab the prompt goes to; kept on
> the round, and it sets that tab's "last markup" for `resolve_markup`). Its
> answer carries `markup: { id, rev, saved }` whenever the round was
> recorded (absent when the object could not be written — the Submit
> stands). A Submit from a view that minted no round id gets one minted on
> the backend (the prompt then names no round to tick). `markups_save`
> answers `id: ""` with `ended: true` when a first write had nothing to keep
> (no object made). `markups_read` with neither `path` nor `id` rejects
> `invalid_markup`. An undo that succeeds sets its round `undone` itself.

### 2.4 The MCP lane (`services/mcp/markup_mcp.rs`, `commands/markup_mcp.rs`)

Reach, wiring, token binding and the switch are unchanged. Tools:

| Tool | Args | Does |
|---|---|---|
| `markup_list` | `{}` | the project's open markups: handle, file, kind, counts (unsent, sent, ticked), rounds (id, tab label it went to, when, state), open asks count |
| `markup_read` | `{ markup?, file?, round? }` | one markup as text, capped like a prompt (`MAX_PROMPT_BYTES` × 2, omission note): file, each round's `listing` with a ✓ on ticked marks and its marked copy's path, then the unsent marks worded without anchors (kind, colour, page, rough place, note text, comment) under "Draft — not sent yet, do not act on these unless the user asks" |
| `markup_ask` | `{ markup?, file?, questions }` | as today; bound to the markup |
| `markup_withdraw` | `{ id }` | as today |
| `markup_done` | `{ markup?, file?, round, marks }` | ticks, written into the object |

Which markup a call means (`resolve_markup`): `markup` handle; else `file`
(`resolve_file`, then `find`); else the calling tab's last one (an in-memory
map tab → handle, set when a Submit names the tab as target and by the tab's
own read/ask/done); else the project's only open markup; else the refusal
`markup_not_found` listing up to 10 handles with their files. `markup_ask`
with a `file` that has no object creates an empty one (the ask holds it
open). `markup_done` without an object: `markup_not_found`.

Asks: memory, keyed by `(project, markup id)`, each with its asker
(schedule target + session); one open ask per asking tab (a new one
supersedes that tab's, as today). Budgets per tab per hour: 20 asks, 60
`markup_done`, 120 `markup_list` + `markup_read`. Ticks no longer live in
`tick_store` (deleted with `merge_ticks`, `MAX_PEER_TICKS`, the admin
`MarkupTicks` request and `markup_mcp_ticks`).

View side: `markup_mcp_list({ projectId, markupId })` → the markup's open
asks from every tab, each `{ …, asker: { scheduleTargetId } }`;
`markup_mcp_answer({ projectId, askId, answers })` → `{ prompt, receipt,
scheduleTargetId }` (the tab to queue the prompt for); `markup_mcp_reopen`,
`markup_mcp_dismiss` by `askId`. The window still merges the Mobile host's
asks over the admin socket (`AdminRequest::MarkupList` … re-keyed).

`INSTRUCTIONS` and `docs/context/markup_mcp.md` are rewritten for the object.

> **R1 contract deviations (flagged).** `markup_list` names the tab a round
> went to as "this tab" / "another tab" / "no tab": the backend has no store
> of tab labels. Rounds do not go `out → done` when their tab's session dies
> (no backend view of whether a target lives across both processes): a view
> sets `done` with `markups_round_state` on the turn's end, as §4 has it.
> An empty markup ends when its last ask closes only if this process holds
> no other ask on it; asks held by the other process are not seen there, so
> such a markup stays until a later write or a view's save ends it.
> `AdminRequest::MarkupList` takes `markup_id` optional (absent: every open
> ask of the project, which `markups_list` counts); `AdminResponse::MarkupAnswered`
> carries `target`. `Tick.by` is the ticking tab's schedule target id — the
> phone routes must not pass it on.

### 2.5 Phone routes (`services/mobile_control/host.rs`)

Every route through `Catalog::for_device` and `has_folder`; a file is named
only by a sealed files token or an outbox leaf (`markup::validate_source`,
the file browser's gates); what leaves is a handle, a leaf and — when this
phone may open the file — the `file_row` the Focus banner already builds.
Never a path, a raw project id, `listing`, `marked`, `owner` or a schedule
target (a round's tab leaves as the public tab id, or null).

| Route | Body / query | Answer |
|---|---|---|
| `GET /api/v1/projects/{p}/markups` | | `{ markups: MobileMarkupSummary[] }` |
| `GET /api/v1/projects/{p}/markups/at` | `?source=files:<token>\|outbox:<leaf>` | `{ markup: MobileMarkupObject \| null }` |
| `PUT /api/v1/projects/{p}/markups/at` | `?source=…`, `{ base, change }` (≤ `MAX_MARKUP_BODY`) | `{ id, rev, ended }`, `409 conflict` |
| `POST /api/v1/projects/{p}/markups/{id}/finish` | | `{}` |
| `POST /api/v1/projects/{p}/markups/{id}/rounds/{round}` | `{ state }` | `{ rev, ended }` |
| `GET /api/v1/projects/{p}/markups/{id}/questions` | | `{ asks: [{ id, file_name, questions, tab }] }` (the tab-scoped card's ask, plus `tab`: the asking tab's public id, or null) |
| `POST …/markups/{id}/answer`, `…/dismiss` | as today's | as today's |
| `GET /api/v1/markups/attention` | | `{ projects: { <public id>: { asks, ticked } } }` for Home (a project with neither is left out) |

`MobileMarkupSummary { id, fileName, kind, rev, updated, missing, unsent,
sent, ticked, asks, rounds: [{ id, at, tab, state }], file: MobileMarkupFile
\| null, outbox: <leaf> \| null }`. `MobileMarkupObject` = the object minus the
server-only and path-bearing fields, plus `file` (that row, or null),
`fileName` and `outbox`: `{ v, id, kind, file, fileName, outbox, created,
updated, rev, fingerprint, pages, sent, message, messageRev, rounds: [{ id,
at, tab, origin, mode, undo, noUndo, state }], ticks: [{ round, page, mark,
at }] }`. `outbox` (R2 addition) is the stamped leaf of an outbox copy's
markup — the phone's `outbox:<leaf>` source for a file it has no row for.
The host answers these from the files
itself, window open or not; only answering an ask still goes to the process
that holds it (`markup_call` / `markup_here`, unchanged in spirit). The
file-listing routes (files library, outbox) add `markup: "open" | "needs"`
to a row whose file has an object.

## 3. Shared core (`mobile-web/src/markup/`, imported by the desktop as is)

- `object.ts`: the types above; `MarkupTransport { list, read, save, finish,
  roundState }` (desktop: `invoke`; phone: `api.ts`); `markupAttention(summary,
  tabState)` → `"asks" | "ticked" | "working" | "unsent" | "sent" | "missing"`
  and `sortMarkups` (that order, then newest); `landing(object, asks, ticks)`
  → the page to open on (§6).
- `wire.ts`: `encodeChange(before, after)` (pages whose `PageLayer` object
  changed; the sent side; the log as `MarkRef`s) and `decodeObject(wire)` →
  `{ layer, rounds, ticks, message, rev }` with the log's marks shared with
  the sent side again (so `tickedMarks`' by-reference path holds).
- `sync.ts`: `createMarkupSync(transport, source)` — the one save queue (one
  write in flight, the newest waiting change replaces the one before; replaces
  the desktop's `drainSaves` and the phone's `persist`), `conflict` → re-read →
  rebase (the foreign pages are taken, the writer's own pages that did not
  conflict are sent again; a page both changed keeps **both**: the writer's
  marks not already on the newer page are appended — ink is never dropped) →
  `onForeign`; `adopt(rev)` when a change event or poll shows a newer `rev`
  and nothing is waiting. `acknowledge(draft, saved)` takes a write the host made for the
  view (a Submit's round) as its own, then re-reads without writing the view's
  older layer back. `dispose()` drops no ink: a write still waiting goes out,
  unheard (P1).
- `store.ts`: the IndexedDB store keeps (a) the undo cache `{ rev, past }`
  under `markup:<id>`, (b) the phone's **pending change** under
  `pending:<project>:<source>` — what could not be saved yet (no link),
  replayed on the next reachable save, so drawing offline never loses ink —
  and (c) the legacy records until adopted (§7). `adoptLegacyLayer` hands back the record's undo steps
  (`past`, re-interned with `wire.ts` `internSteps`) and takes the fingerprint
  to stamp when the record is someone else's copy (P1).

## 4. Desktop (`src/`)

- `lib/viewers/markups.ts`: the transport, `markups_*` calls, `openMarkup`.
- `stores/viewers/markups.ts` (Zustand): summaries per project, loaded when a
  project is first shown and on `markups-changed` (through `subscribeTauri`,
  pane-visible gating where a component reads it); selectors `forFile`,
  `forTab(ptyId)`, `needsYou(projectId)`.
- `usePdfMarkup.ts`: the layer, message, rounds (`round`, `past`,
  `roundTargetId`, `noUndo`), ticks come from the object through `sync.ts`;
  IndexedDB layer reads/writes, `listMarkupTicks`, the every-tab ask scans
  (`askWaiting`, `askElsewhere`) go. Asks: one listing per markup; the card
  names the asking tab; an answer is queued for `scheduleTargetId` of the
  answer. The chosen target survives a remount: default = the hosting tab
  (`MarkupHostTabContext`, another session's uncommitted work — see
  Organisation), else the newest round's target, else `defaultTarget`.
- `useMarkupHost.ts` / `lib/viewers/pdfMarkup.ts`: claims deleted (decision
  9); `enter` no longer takes over; a pending "enter Mark up" request
  (`requestMarkupEnter(projectId, file)`, consumed when the viewer of that
  file is shown) is how the list, the file marker and the agent tab's way
  back open a markup. `stores/viewers/markupLinks.ts` is deleted:
  `TerminalPromptStrip` reads `forTab(ptyId)` (rounds out for this tab, asks
  by this tab) and calls `openMarkup`.
- **Finish** in `PdfMarkupBar` (beside Done; `ConfirmDialog` through
  `useDialogs()` naming the marks left) → `markups_finish` → the mode leaves.
  The object ending by itself leaves the mode with a one-line note.
- Markers: `files/FileTree.tsx` shows a pen marker on a file with an open
  markup (beside the git marker; accent when it needs you); the Mark up
  button's dot reads the store instead of `askWaiting`.
- List: a **Markups** group in the cockpit's Needs-you rail
  (`lib/cockpit/decisions.ts`, `CockpitRail.tsx`, `CockpitRailIcons.tsx`,
  `RootRail.tsx`): a row per open markup that needs the user (question, ticks
  to approve), then the others folded; a row opens the file in Mark up
  (`openMarkup`); its menu has Go to tab and Finish. Built with the shared
  frames (add-menu skill for any floating surface).
- `ImageView.tsx` follows through `useMarkupHost` (no host-specific code).

## 5. Phone views (`mobile-web/src/`)

`MarkupView.tsx` reads and writes the object through `sync.ts` (`api.ts`
transport), keyed by the source it already has; `submitted` / `past` come
from the object's rounds; ticks from the object; asks from
`…/markups/{id}/questions` for **every** tab (the card names the tab), so a
PDF opened from the file browser shows its ✓ and questions too. One poll
(3 s while a markup view or the list is on screen and visible, on agent
edges) reads `GET …/markups` and re-reads the object when its `rev` moved.
`filesPlace.ts`'s `keepMarkupTab` / `marked` cards and
`markup/recoverCards.ts` are replaced by the objects (§6); `adoptFrom` goes
(an outbox copy resolves to its file's object on the host).

## 6. Phone navigation through markup objects

Principles: **one list, several doors · every row says what it needs from
you · a tap lands on the spot that needs you · move between markups without
going back · Back closes one thing.**

### 6.1 The list: `components/MarkupsSheet.tsx`

A full-height sheet of the project's open markups, in sections that only
show when they have rows:

| Section | A row is here when | Its status line |
|---|---|---|
| **Needs you** | a question waits, or marks are ticked and not approved | "1 question · 3 done" |
| **With an agent** | a round is out and its tab is working | "Claude is working · 5 marks" |
| **Drafts** | only unsent marks | "4 marks not sent" |
| **Sent** | sent, nothing new | "5 marks sent · 2 h ago" |

A row: the cover (`PdfFileCover` or the picture's thumb when this phone may
open the file, the file glyph otherwise), the name (`FileName`), the status
line (at most two facts, the most urgent first), a chip with the tab the
newest round went to. **Tap** opens it (§6.3). **Hold or ⋯** → `OptionSheet`:
Open · Go to *tab*'s chat · Finish… (`ConfirmSheet`: "Finish this markup?
*n* marks will be removed."). A markup whose file this phone may not open
(a project file while the desktop's file switch is off) is dimmed with
"Open it on the desktop"; Go to chat and Finish still work. Empty: "No open
markups. Open a PDF or picture and draw on it to start one." Unreachable:
the last list, a "Not reachable" line, nothing lost.

### 6.2 The doors (all open the same sheet)

1. **Project screen** — where the phone-only markup cards were: a **Markups**
   strip of up to three rows (highest attention first) and "All markups (n)".
2. **Project drawer** — a `menu` row "✎ Markups" with a badge of how many
   need you. The drawer of a tab's Focus view has it too.
3. **Inside `MarkupView`** — with more than one open markup the head's file
   name is a button ("paper.pdf ▾") that opens the sheet with the current row
   checked; picking another switches in place.
4. **An agent tab's chat** — a slim bar over the composer while that tab has
   rounds out or asks: "✎ paper.pdf · 2 done" (opens it), or "✎ 3 markups"
   (the sheet, filtered to this tab). It is the bar that already brings a
   tucked-away viewer back (`markupAway`): one bar, both jobs.
5. **Home** — a ✎ badge on a project row whose markups need you, and a
   "Markups" count in `NeedsYou` (`GET /api/v1/markups/attention`, read with
   its activity poll) that opens the project's sheet (or, with several
   projects, a short list of them first).
6. **File rows** — `FilesLibrary` rows and the outbox grid show a ✎ dot on a
   file with an open markup (accent when it needs you), from the row's
   `markup` field.
7. **Focus banner** — "The agent asks about *file*" opens through the
   markup's handle, so it works for a markup started on the desktop too.

### 6.3 Landing and moving on

- **Landing** (`landing()` in `object.ts`): the page of the first open
  question's pin (the Agent sheet opens with it) → else the first ticked
  group → else the first unsent mark → else the page last looked at
  (remembered per handle in localStorage). Never blindly page 1.
- **Next chip** — one chip over the dock, shown only while something needs
  you: "Question 1 of 2 ›", then "3 done · review ›" (steps through the ✓
  groups with the existing mark-jump scroll), and when this markup needs
  nothing more: "Next: slides.pdf ›", which switches to the project's next
  markup that needs you. After the last: a toast "All caught up".
- **Switching in place** replaces the viewer's file (remount keyed by the
  handle) and *replaces* its Back layer: Back from the third markup returns
  to where the first was opened from, not through all three.
- **No new swipes**: the drawer and Back own the horizontal ones, fingers
  scroll and draw.
- **Finish**: ⋯ → "Finish markup…", and after an Approve all that leaves
  nothing, the object ends by itself: toast "Markup finished", the view
  falls back to reading the file (it does not close).
- **Back / Escape** close one thing (`useBackLayer`, `closeTop`): the sheet,
  then the view.

## 7. Adopting old layers

When a view opens a file and its local store still holds a legacy record
(desktop: `layerKey(projectId, { files: absPath })`; phone: the `files:` /
`outbox:` keys): no object → the record becomes the object (one save with
`base: null`, its sent side and log included); an object exists → the
record's **unsent** marks not already there are appended and its sent side
is dropped. Then the legacy record is deleted. Remarks and Black out records
are not touched. Tests cover both branches and a record that cannot be read.

## 8. Docs, strings, tags (in the same changes)

i18n keys in `src/lib/i18n/en.ts` (phone strings where the phone's live);
`UntestedTag` + register rows `desktop.markup.objects`,
`desktop.markup.list`, `mobile.markup.objects`, `mobile.markup.nav`; help
paragraphs in `docs/help/` (desktop markup, mobile) for the object, Finish,
the list and the agent tools; `docs/context/markup_objects.md` (new, the
rationale: this plan's Why + decisions, short) and updates to
`docs/context/markup_mcp.md` / `phone_markup.md`; file map rows (one line
each) for every new or reshaped load-bearing file; manual QA boxes in the
matching `todo/<group>.md` with the four platform child pairs.

## 9. Known limits (v1)

- A renamed or moved file leaves its object behind as "file missing".
- Unsent marks reach an agent as words without a picture or anchors.
- A round's `out → done` needs a view to see the finish (or the session to
  end); with no view open the object stays listed until then.
- Remote, VM and container projects: no Mark up, as before.
- No push notification for a new ask.

## Organisation

Four implementers (opus), two waves of two, each in its own worktree reset to
the integration branch **`markup-objects`** (branched from `develop`; its
first commit is this plan). The contract in §1–§2 is fixed text: the frontend
steps code against it with mocked transports while the Rust steps build it.

| Agent step | Wave | Plan sections | Main files |
|---|---|---|---|
| **R1 Rust core** | 1 | §1, §2.1–§2.4, §7 (backend half of an old-bundle Submit) | `services/markups.rs`, `commands/markups.rs`, `services/mcp/markup_mcp.rs`, `commands/markup_mcp.rs`, `commands/pdf_markup.rs`, `mobile_control/markup.rs`, `markup_rounds.rs` (owner), `command_class`, `docs/context/markup_objects.md` + `markup_mcp.md` |
| **D1 Shared core + desktop** | 1 | §3 (first, as its own commit), §4, §7 (desktop), §8 (desktop) | `mobile-web/src/markup/{object,wire,sync,store}.ts`, `src/lib/viewers/{markups,pdfMarkup,markupQuestions}.ts`, `src/stores/viewers/markups.ts`, `src/components/embed/pdf/{usePdfMarkup,useMarkupHost}.ts`, `PdfMarkupBar.tsx`, `PdfMarkupQuestions.tsx`, `files/FileTree.tsx`, cockpit rail, `TerminalPromptStrip.tsx` |
| **R2 Phone routes** | 2 | §2.5, §2.3 (phone Submit), decision 13, cross-check of R1 ↔ D1 wire shapes | `mobile_control/host.rs` (+ `host/tests.rs`), `admin.rs`, `MobileBridgeHost` bridge commands, `web_client.rs` |
| **P1 Phone views + navigation** | 2 | §5, §6, §7 (phone), §8 (phone) | `mobile-web/src/api.ts`, `components/MarkupView.tsx`, `MarkupsSheet.tsx` (new), `screens/Project.tsx`, `ProjectFiles.tsx`, `filesPlace.ts`, `screens/Home.tsx`, `NeedsYou.tsx`, `screens/Terminal.tsx`, `FilesLibrary.tsx` |

Rules for every step: implement only your step; run `scripts/gates.sh` for
what you touched; commit green on your branch; write your section of the
handoff (shas, choices, gotchas, gate results with test counts, "Flagged for
user"). Low on context: stop at a green commit and say what remains. A
contract change you find necessary: make it in this plan's §1–§2 in the same
commit and flag it — the other step reads the plan, not your code. Another
session has uncommitted work in `usePdfMarkup.ts` (`defaultTarget(targets,
readAt, host)`, `useMarkupHostTab`), `TerminalReaderView.tsx` and
`markupHostTab.ts`: D1 builds on that shape (copy it in) and leaves those
lines textually as they are, so the landing merge is clean.

The main session merges the waves, runs the gates on the merged range,
lands on `develop`, runs `npm run backend:stale`, and reports. Nothing is
run live; the report lists click-through steps for the user.
