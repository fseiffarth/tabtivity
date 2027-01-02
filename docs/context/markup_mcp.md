# Markup MCP

An MCP server, `tabtivity-markup` (`services::markup_mcp`, route
`/mcp/markup`, `Caller::Marker`), through which every local agent tab of a
project reaches the project's **markup objects** (`services::markups`,
`docs/context/markup_objects.md`): one per marked file, holding the user's
marks, the rounds sent to tabs, the questions and the ticks. Plan:
`docs/markup_objects_plan.md` §2.4 (earlier: `docs/done/markup_questions_mcp_plan.md`,
`docs/done/markup_tick_approve_plan.md`). On by default
(`Settings::markup_mcp`, absent = on; switch in Manage CLIs → Advanced).

| Tool | Args | Does |
|---|---|---|
| `markup_list` | `{}` | the project's open markups: handle, file, kind, unsent / sent / ticked counts, open asks, rounds (id, "this tab" / "another tab" / "no tab", when, state) |
| `markup_read` | `{ markup?, file?, round? }` | one markup as text (≤ `MAX_PROMPT_BYTES` × 2, an omission note past it): each round's `listing` with ✓ on ticked marks and its marked copy, then the unsent marks under "Draft — not sent yet, do not act on these unless the user asks" |
| `markup_ask` | `{ markup?, file?, questions }` | 1–4 questions, 2–6 options, optional `page` + `quote` each; bound to the markup |
| `markup_withdraw` | `{ id }` | takes back this tab's own ask |
| `markup_done` | `{ markup?, file?, round, marks: [{ page, mark }] }` | ticks, written into the object |

**Which markup a call means** (`resolve_markup`): the `markup` handle; else
`file` (`resolve_file`, then the object of that file — `markup_ask` makes an
empty one, held open by the ask; `markup_done` never makes one); else this
tab's last markup (memory: set by a Submit naming the tab as `target` and
by the tab's own read/ask/done); else the newest round sent to this tab;
else the project's only open markup; else `markup_not_found` listing up to
ten handles with their files.

How often the agent may ask is the reader's dial, not the instruction:
`markup::ASK_LINES` (five stops, default `DEFAULT_ASK` = Ask often), put after the
instruction in the Submit prompt. A round started outside a chat
(`markup::Origin::Viewer`) gets `VIEWER_ASK_LINES` + `VIEWER_ASK_ONLY`: ask
only with `markup_ask`, never in the reply or the CLI's own picker. The
prompt's second line names the handle and round and points at `markup_read`
"if you have it" (`markup::handle_line`).

**Instructions vs skill.** The server's `instructions` hold only the rules that
must hold without a skill; the routine, limits and budgets are the
`<slug>-markup` skill (`agent::lane_skills`, tests pin them to the lane's
constants). `docs/mcp_skill_split_plan.md` says why.

## Why it is shaped this way

- **The markup is the address, not the tab.** Before, asks and ticks lived
  under `(project, scheduleTargetId)`, so only the tab a round went to could
  see or tick it. Now any tab of the project lists, reads, asks about and
  ticks any open markup; the asker is kept on each ask only to know where
  the answer goes.
- **The ask does not block; the answer is a prompt.** A person needs
  minutes, the listener's sockets live 30 s, and CLIs time out MCP calls.
  `markup_ask` returns `shown` with an `ask-<hex>` id and the markup handle at
  once and tells the agent to end its turn. The answer is typed into the
  asking tab (`scheduleTargetId` of `markup_mcp_answer`'s answer) through the
  markup Submit's own delivery. There is no polling tool.
- **The window delivers, for both views.** Answering is one operation:
  validate, mark answered, build the prompt (`answer_prompt`, English,
  deterministic, capped at `markup::MAX_PROMPT_BYTES`, fixed first line so it
  never starts with `/`, `!`, `#`, `$` or `@`), queue it. The phone only sends
  option indices and Other… text.
- **The reopen receipt.** The ask is closed before the prompt is queued, so
  two views cannot both deliver. If queueing fails, the caller hands back the
  receipt (`markup_mcp_reopen`) and the ask opens again — only for that
  answer, and not when another view answered, a newer ask came in, or it was
  withdrawn, dismissed or expired. A `markup_withdraw` that finds the ask
  already answered spends its receipt. The receipt never leaves the window.
- **One open ask per asking tab**, whatever the markup: a new ask supersedes
  that tab's open one (`replaced`; its late answer is `superseded`). An ask
  also ends when answered, withdrawn (by its asker only), dismissed
  (**Answer in chat instead**), after 24 h, or when its session dies
  (`markup_mcp::sweep()` on PTY exit and revoke). Memory only. When an ask
  closes and no other ask of this process holds its markup, an empty markup
  ends with it (`markups::end_if_empty`). An answered ask does not end it.
- **Ticks are in the object.** `markup_done` writes `(round, page, mark, by,
  at)` into the markup (`markups::add_ticks`, ≤ 5 000, a tick already there
  is a no-op, `{ status: "ticked", count }` counts the new ones). `by` is the
  ticking tab's schedule target id and never goes to the phone. Views map a
  tick onto a sent mark through the object's own log
  (`sent.log[round].pages[page][mark - 1]`); a tick that matches nothing is
  not counted (`MarkupObject::tick_matches`). Nothing is removed without the
  user's tap.
- **Anchors are page + quote, not coordinates.** Agents quote text well and
  place coordinates badly. The desktop finds the quote in pdf.js text runs;
  the phone asks its sealed PDF frame. Marks carry no ids.
- **Files resolve strictly.** `file` is resolved on the host under the
  `projects.json` root (`resolve_file`: plain names, no hidden parts except
  the outbox, a regular file with no link on the way), then mapped to its
  markup identity — an outbox copy is its project file's markup.
- **Local only, with git push's locality check.** Wired by
  `apply_markup_to_spawn` for local project agents only — not remote or
  worker tabs, VM or container projects. Wiring is help's: Claude
  `--mcp-config`, Codex `-c mcp_servers.…`, tool-tagged Vibe via
  `VIBE_MCP_SERVERS`, other CLIs the inert `TABTIVITY_MARKUP_MCP_TOKEN` /
  `_URL` pair.
- **Budgets and refusals.** Per tab per rolling hour, counted by tab id (a
  respawn does not reset them): 20 `markup_ask`, 60 `markup_done`, 120
  `markup_list` + `markup_read`. Refusals are normal results `{ status:
  "refused", category, message }`: `invalid`, `file_not_found`,
  `markup_not_found` (+ `open`), `budget` (+ `retryAfterSecs`), `off`.
  Switched off, running tabs still answer `initialize` and `tools/list`. Text
  is cleaned (`strip_invisible`, whitespace collapsed). Tool calls and
  refusals get an audit row (session, tool, category, never text); the
  handshake gets none.

## View side (`commands/markup_mcp.rs`)

- `markup_mcp_list({ projectId, markupId })` → the markup's open asks from
  every tab, oldest first, at most one per asking tab: `{ id, markup, file,
  fileName, createdAt, questions, asker: { scheduleTargetId } }`.
- `markup_mcp_answer({ projectId, askId, answers })` → `{ prompt, receipt,
  scheduleTargetId }`; `markup_mcp_reopen({ projectId, askId, receipt })`;
  `markup_mcp_dismiss({ projectId, askId })` (idempotent).
- The markups' own commands (`markups_list` / `_read` / `_save` / `_finish` /
  `_round_state`) are in `commands/markups.rs`; ticks are read from the
  object. `markup_mcp_ticks` is gone.
- `markup-mcp-changed` rings when an ask opens or closes; `markups-changed
  { projectId }` on every object write.
- **Phone routes** (plan §2.5, `docs/context/markup_objects.md` "The
  phone"): the markup-scoped `…/projects/{p}/markups/{id}/questions|answer|
  dismiss` list every tab's asks on one markup, each with its tab's public
  id. The tab-scoped routes are adapters (decision 13), answered by the host
  from the objects: the asks that tab made on the shown file's markup (all
  its asks for the banner), the ticks of that markup (of the rounds sent to
  the tab for the banner). What crosses is unchanged: the ask's random id,
  questions, the file's leaf; ticks `{ round, page, mark }`.

## Two processes

A tab's asks live in the process that spawned it: the window, or the Mobile
host for a tab it started with no window (`docs/headless_mcp_plan.md` phase
1b; its own listener and token store). The markups are files both read.

- **The window reads both stores.** Its commands read its own asks, then the
  host's over the admin socket (`AdminRequest::MarkupList { project_id,
  markup_id? }`, `MarkupAnswer`, `MarkupReopen`, `MarkupDismiss`, answered by
  `admin_markup` in the host) and merge to the newest per asking tab
  (`merge_asks`). An answer tries the window's store, then the host's; for a
  host ask the window mints the receipt, so a reply lost on the way back
  (`markup_failed`) still lets it reopen that answer, at once or before its
  next request to the host. A dismissal goes to both. The peer is set once
  (`use_host_peer`); with no host the connect fails at once. A host from
  before this answers an error, read as no asks.
- **The host tells the window.** Its ask hook and its markups hook both send
  `Notice::Markup` → `poke_desktop(["markup"])` → the window re-emits.
- **The phone path.** Lists: the host reads its own asks and the window's
  (`DesktopRequest::MarkupAsks`, answered by the window's bridge in Rust from
  its own store only) and merges them (`markup_objects::open_asks`). Answer
  and dismiss (`host.rs` `markup_call`): a window open → the request goes
  there. No window, or one that does not know the tab → the host answers
  from its own store (`markup_here`, an answer held with
  `headless::hold_prompt`) when it holds that ask, asked by that tab
  (`markup_held_here`); else the quiet `desktop_unavailable`.
- **A server daemon** serves the lane itself (`Runtime::serves_markup`): its
  browser client's commands and the phone routes read the same process.

## Known limits

- **The token is inherited** by every process in the tab, as with the
  schedule, push and help lanes. Anything in the tab can put a card in front
  of the user — and nothing more: only the user's tap writes into the tab.
- **Every question must be answered** (single-select: exactly one). Partial
  answers go through **Answer in chat instead**.
- The desktop card shows only while markup mode is on (the target tab is
  chosen when it comes on); it comes up by itself over the view
  (`PdfMarkupAskFloat`), × or Escape leaves the ask in the agent panel. `usePdfMarkup` also lists the project's other
  agent tabs for the file (on screen only, keyed by their ids): with the mode
  off every one (`askWaiting` — the Mark up button is underlined and opens
  the strip on the asking tab), while marking every one but the chosen
  (`askElsewhere` — the strip names it with **Show its questions**, which
  switches the target).
- The phone's Focus banner opens an outbox file, or a project file only while
  the file browser is switched on (`file_row`); otherwise it names the file.
- Pictures get no pins. A picture opened from the banner needs a tap on Mark
  up before the card shows.
- Out of v1: mark ids, remote/VM/container tabs, a push notification for a
  new ask.
- **A dialog of the CLI's own is never answered from the markup view** — a
  permission prompt (Allow / Deny), the CLI's question picker. Approving a
  command needs the whole dialog and what it was drawn onto, which only the
  tab shows, and the screen parse that would carry it is a guess per CLI
  version. While a round waits on one, the pill shows its question line
  read-only (`submitState` `dialogLine`) and a leading way there: desktop
  **Answer in tab** (`showTarget`; the line comes from
  `lib/agents/tabDialog.ts`, which redraws the hidden tab's retained output —
  `pty_scrollback` — offscreen, since a hidden pane's xterm is not fed),
  phone **Answer in chat** (`toChat`; the Focus screen's own `liveQuestion`)
  or, for a round sent to a new tab, its **Open tab**.

## User-run live QA

Only after choosing to load a build with the backend; agents never restart
the app. QA group-h 31bt.

1. Desktop: open a PDF of a local project in the viewer, **Mark up**, draw an
   ambiguous arrow, Submit to a Claude tab. The agent calls `markup_ask`; the
   card appears over the page with `?n` pins at the quoted words. Pin → card
   scrolls to and flashes its question; **Show on page N** → the page
   scrolls to the pin and lights the quote.
2. Pick an option and **Send answers**: the answer arrives as the next prompt (mid-turn: queued),
   the card disappears on the desktop and the phone, the round pill follows
   the turn.
3. Ask twice: the first card is replaced. Answer from a stale card (phone
   left open): `superseded`, nothing typed.
4. Other… with typed text; a multiSelect question with **Send answers**;
   **Answer in chat instead** closes the card everywhere.
5. Phone: the same PDF from the tab's outbox in `MarkupView` — the card on
   top of the palette ("The agent asks · n"), pins from the sealed frame,
   a tap only picks and **Send answers** sends (never one tap, even for one
   single-select question; the fresh card ignores taps for 1.2 s — it opens
   under a pen mid-stroke), folding and reopening on a new ask. Several
   questions show one at a time, paged with ‹ n / m ›; a pin turns the card
   to its question and picks survive paging. In reader mode too. The
   desktop card follows the same rules.
6. Phone Focus: the banner "The agent asks about <file>" with **Open** for an
   outbox file, and for a project file while the file browser is on (opens
   it in the files viewer, Mark up shows the card); without Open otherwise.
   Desktop: mark up for one agent tab while another asks about the same PDF —
   the strip names it, **Show its questions** switches to it.
7. Delivery failure: make queueing fail (e.g. the tab's schedule cap) — the
   card stays with "still open, try again" (desktop) / `delivery_failed`
   (phone), and a retry delivers.
8. Window closed (headless host): a window tab's asks are gone with the
   window, so the phone shows no card and no error for it. Codex tab: the
   same flow. A tab the phone created with the window closed: see 8c.
8b. Server daemon (no window): a project agent tab opened from the browser
   client has `markup_ask`; its card shows in the browser's markup view and
   on the phone; answering from either types the prompt into the tab, the
   other card closes; ticks show on both.
8c. Host-spawned tab (Mobile on, **window closed**): create a Claude tab from
   the phone, mark up a PDF in it and Submit. The agent calls `markup_ask`
   and `markup_done`: the phone's card, ✓ badges and **Approve all** show
   (the poll is 3 s); answering types the prompt into the tab (a held prompt
   the host's scheduler types). Then open the window: the same tab's markup
   view shows the same card and ticks; answering there queues the prompt
   through the window's scheduler and closes the phone's card. Open the
   window *first*, then ask: the desktop card appears at once (the host
   pokes the `markup` slice). A window tab and a host tab asking at the
   same time keep separate cards.
9. Manage CLIs → Advanced switch off: a new tab has no `markup_ask`; a tab
   opened before answers `off`.
10. Markup objects: Submit a round to tab A, then ask a second agent tab B
   of the same project to call `markup_list` and `markup_read` — it sees
   the markup's handle, the round (sent to "another tab") and the unsent
   draft marks; B's `markup_done { markup, round, marks }` puts ✓ on the
   view's marks, and B's `markup_ask { markup }` card answers into tab B.
