# Phone and desktop redesign — plan

> **Status (2026-12-24):** steps 1–5 built; the terminal at full
> width and the closed side panel (step 4) are not drawn and not built.
> Nothing here has been run live.

Mockups (private to the user): the "Merged" and "Landscape" pages of the
canvases *Tabtivity phone redesign* and *Tabtivity desktop redesign*. Where a
mockup and this page differ, this page wins.

## Fixed decisions (user, 2026-12-21/22)

- **Phone:** four sections, Inbox · Projects · Tools · You. Inbox opens first.
- **Phone held sideways:** Focus. One thing at full width, places on the left
  edge, actions and answers on the right edge.
- **Tablet, landscape:** Two panes. Section rail, list, detail; changes open as
  a third pane and the list narrows.
- **Desktop:** today's layout with merged bars, plus an Inbox view in the side
  panel and an Inbox page showing what a command does beside its question.
- The Board variant is not built.
- **Evolve Lantern.** The new structure renders only in Lantern; Classic keeps
  its screens (`docs/context/lantern_ui.md`, The contract).
- Colour means state or the one main action. Rounded corners. The facts strip
  stays directly above the composer. User bubbles and desktop type sizes stay.

## What already exists

| Need | In the code |
|---|---|
| Who needs me, on the phone | `NeedsYou.tsx`, `needsYouGroups.ts`, `lantern/QuayDeck.tsx`, `getActivity` (5 s) |
| Sections | `TABS` / `TabBar` in `App.tsx`; `lastPlace.ts` and the push links name sections |
| Tools and settings | rows and sheets inside `Home.tsx` |
| Tiers | `useTier.ts` (`TABLET_QUERY`, `SPLIT_QUERY`, `PHONE_LANDSCAPE_QUERY`), mirrored in `style.css`, checked by tests |
| Sideways phone chat | composer docked on the right (`phoneLandscape` in `Terminal.tsx`) |
| Tablet chat columns | `ChatTabsRail`, `ChatOverview` (`docs/ipad_chat_columns_plan.md`) |
| Desktop inbox | `CockpitRail` (all decision groups), `RootRail`, `NeedsYouPopover` |
| Side panel views | one table, `sidePanelViews.ts` |

**The one gap:** `/api/v1/activity` says a tab is asking, not what. The phone
reads questions off the live screen inside the chat (`selectPrompt.ts`,
`useLiveQuestion.ts`). Answering from the Inbox needs step 3.

## Steps

Each step lands alone, is usable alone, and carries its i18n keys, help
paragraph, untested pill and filemap row.

### 1. Phone sections and Inbox

- Sections in Lantern: Inbox, Projects, Tools, You. To-do, Calendar and Mail
  stay sections in the route, so remembered places and notifications keep
  working; the bar shows them under Tools.
- Inbox: jump counts, then Needs you, To review, Running, Today, from the
  reads `NeedsYou` already makes. A tap opens the chat; Continue acts in place.
- Tools and You take their rows from Home; Home keeps the project list.
- A section the desktop switched off for this phone disappears from Tools too.
- **Built 2026-12-22**, not run live (`mobile.inbox` in the register): one
  mounted `Home` draws the part it is given (`homeParts.ts`), the Inbox is
  `lantern/InboxList.tsx`. The Quay stays in the code until the
  user has tried the Inbox; then it goes.

### 2. Phone chat and project screen

- Chat header: lamp strip with names across the asking and running agents,
  then the labelled Chat / Terminal switch.
- Project: Agents, Files, Git and Markups as tabs; New agent and Shell in a
  fixed foot.
- Tab options sheet in three groups: this chat, this tab, end.
- `Terminal.tsx` is at its size budget: the header moves to its own component
  first, with no visible change, as a separate commit.

### 3. Answering from the Inbox (backend)

- The desktop window reads the question with the phone's own parser and adds
  `question` (text, command, option labels, `signature`) to the activity row.
  Text is bounded and goes through `shell_mask`.
- `POST /api/v1/tabs/{id}/answer` takes `{ signature, option }`. The desktop
  re-reads the screen and refuses with `409 question_changed` unless the
  signature still matches; only then does it type the option's keys. The phone
  never sends keys.
- The card shows the full command before Yes. A command too long to show whole
  offers only "Open chat". So do free text, several questions and tick lists.
- An older desktop sends no `question`: the card opens the chat, as in step 1.
- Tests: stale signature, two taps, two phones, masked paths and secrets.

### 4. Sideways

- Phone: section bar becomes the left edge, New agent and Search the right
  edge; in a chat the lamps take the left edge and the question panel sits
  right, above Dictate and Send.
- Tablet: Inbox beside the chat, using the split that Projects has.
- Turning never remounts the composer: draft, cursor and attachments survive.
  Reading position is held by message, not by pixels.
- The terminal at full width and the closed side panel were not drawn: draw
  them before building.

### 5. Desktop

- `inbox` view in `sidePanelViews.ts`, app-wide, rendering `CockpitRail`; the
  rail icon carries the count.
- Cockpit Now becomes Inbox and gains the context column: what the command
  touches, files changed by this agent, its last command.
- Top bar: one "need you" button and the next waiting item, hidden while the
  Inbox view is open.
- Projects menu, search and tab menu: regroup existing entries, no new ones.

## As built (2026-12-24)

- **Answering (3):** buttons only for a Claude shell-command permission whose
  command is the one waiting call in the session's own record, and for a single
  single-choice Claude question. Everything else opens the chat. The phone's
  access is asked for again right before each key; Enter goes out only once the
  highlight stands on the picked row. Left open: the few milliseconds between
  the last read of the pane and the key.
- **Chat (2):** the lamp strip shows only while another agent asks or works,
  and only on a phone; a tablet has its own tab rail.
- **Tablet (4):** with the chat's third pane open the Inbox narrows to 280 px.
- **Desktop (5):** the Quay row is no longer mounted under Lantern. The button
  counts asking, interrupted, agent-reported questions and schedule proposals;
  mail, to-do and calendar alerts stand in the Inbox only. `LanternQuay` stays
  in the code until the user has tried the button.

## Organisation

Disjoint subsystems on a landed base: four implementers at once, each in its
own worktree on step 1's commit; the main session merges them in the order
A, B, C, D and does the final review.

| Agent | Steps | Owns (nobody else edits these) |
|---|---|---|
| A · chat | 2, and the chat half of 4 (lamps on the left edge, question panel on the right) | `Terminal.tsx`, `screens/terminal/`, `Project.tsx`, chat and project components |
| B · answers | 3 | Rust `mobile_control` and its bridge, the desktop side that reads the question, `lantern/InboxList.tsx`, `NeedsYou.tsx`, `homeParts.ts` |
| C · sideways | the section half of 4 (phone edges, tablet two panes) | `App.tsx`, `Home.tsx`, `useTier.ts` |
| D · desktop | 5 | `src/components/` shell, cockpit and header, `sidePanelViews.ts` |

- **Styles:** phone rules go in a new sheet per agent, imported after
  `lantern.css` in `main.tsx`: `lantern-chat.css`, `lantern-answer.css`,
  `lantern-sideways.css`. `lantern.css` is not edited.
- **Shared one-liners** (five dictionaries, `untested.ts`, file map, help) are
  edited in place, small, beside a related entry; the merge resolves them.
- An agent that needs a file it does not own writes the need into its report.
- New agent in the Inbox header is C's (`Home.tsx`), with a project picker.

## Risks

- **Muscle memory.** Home stops being the first screen. Classic stays as the
  way back.
- **Approving from a list** makes a quick wrong Yes easier: hence the signature
  check, the full command, and no violet Yes when several agents ask.
- **Size budgets:** `Terminal.tsx` and `api.ts` may only shrink.
- **Day contrast:** state words on a selected row fall just under 4.5:1; use
  `--ln-*-text` inks or keep the word in secondary ink.

## Not tested

The mockups were checked as pictures only: no device, no users, no rotation.
