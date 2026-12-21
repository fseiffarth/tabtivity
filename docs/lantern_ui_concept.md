# LANTERN: Tabtivity reimagined

> Every agent is a light you can read from across the room.

The design concept behind the Lantern interface (the design canvas's source of
truth, 2026-12-06). The implementation plan is `docs/lantern_ui_plan.md`; where
the two differ, the plan's Fixed decisions win. Names like "Claude asked at
14:28" are the mock-up's sample content, not product data.

---

## 1. What we keep from today, and what we fix

Keep (the product's spirit, already right in the current UI):
- **Calm chrome, colour only for state.** One accent for focus / selection /
  the one primary action; green = agent work, amber = an agent asking you,
  red = urgent. Neutral chips, state on a small lamp.
- **The stroke language for agent state**: dotted = still working, solid =
  finished, amber = waiting on you. It reads at rest, without watching.
- **Agents first.** The needs-you queue, the cockpit (Now / Projects / Tonight),
  one command palette (Ctrl+K, `#` files, `@` tabs), phone steering, the
  flat agent answers with user prompts in bubbles.

Fix (where today feels dense, flat or dated):
- **"Is anything waiting for me?" lives in four places**: the header cockpit
  badge, the root window's Now rail, the phone's Needs-you block and per-tab
  lamps. You have to open a window to see the whole fleet.
- **Chrome is a row of equal icons** (mail, calendar, to-do, models, settings,
  status cluster, clock): flat, nothing ranks.
- **Time is hidden**: "While you were away" and "Coming up tonight" exist, but
  only inside a view you must open. The calendar, schedules and agent turns
  never sit on one line.
- **Small type everywhere** (11–13 px), pills and tabs that all look alike;
  the project is only a pill name, its agents only tiny tab dots.

## 2. The big idea: the harbour at dusk

The workspace becomes a harbour. **Agents are lanterns** out on the water,
each one a round presence whose ring and glow say what it is doing.
**Projects are moorings**: a rounded berth holding its lanterns in a row.
When a lantern needs you, it **sails up to the Quay**, the one band at the top
of every screen where everything waiting on you docks, oldest first. Along the
bottom runs **the Tide**: one strip of time, the last hours on the left, the
night ahead on the right, with every agent turn, schedule, meeting and due
to-do on it. **The Stage** in the middle is where you work (chat, terminal,
PDF, LaTeX). **The Beam** drops from the top when you search, run or ask.

Why this is friendlier, not just prettier:
1. **One place to look.** The Quay is always on screen (desktop band, phone
   top deck). No badge to decode, no window to open: if the Quay is empty,
   nothing waits on you, anywhere.
2. **Peripheral reading.** A lantern says its state by shape *and* motion *and*
   colour (dotted ring turning, an amber flame on top, a badge dot, a square
   core for errors), so it works at a glance, for colour-blind users, and in
   calm mode with no motion at all.
3. **The project becomes a thing you can see.** A mooring shows its agents,
   shells, branch, host and sync at once; today that is spread over a pill,
   a tab bar and a side panel.
4. **Time is a dimension, not a menu.** The Tide answers "what happened while
   I was away" and "what runs tonight" without a click, and joins the
   calendar, to-dos and schedules to the agents' turns.
5. **The same five nouns on both surfaces** (Lantern, Mooring, Quay, Tide,
   Beam): learn once, steer from the phone the way you work at the desk.
6. **Fewer surfaces.** Header icon row + cockpit window + side panel tabs
   collapse into Harbour, Quay, Tide, Beam and one slim rail.

Vocabulary (use these exact words in labels and file names):

| Word | Is | Replaces today's |
| --- | --- | --- |
| Lantern | one agent tab (or a shell, drawn square) | tab lamp, status dot |
| Mooring | one project with its lanterns | project pill, tab bar, project card |
| Harbour | all moorings (scoped by Box) | project strip, cockpit Projects, phone Home list |
| Quay | everything waiting on you | header badge, Now's Decisions rail, phone Needs you, approvals pill |
| Stage | the focused tabs and splits | center panel |
| Tide | the time strip (past + ahead) | Tonight, While you were away, calendar glimpse |
| Beam | the command surface | Ctrl+K palette, quick open, tab search, settings search, ask Tabby |

## 3. Signature moves (the crazy part) and their calm form

Calm mode = the user's "Calm motion" setting OR `prefers-reduced-motion` OR
the CPU paint path. Every move below has a calm form that keeps the meaning.

### 3.1 Surfacing
When an agent asks, its lantern **lifts out of its mooring and sails up to
the Quay** (translate + scale, 420 ms, `--ease-dock`), leaving a hollow ghost
ring in the mooring joined to the Quay by a thin amber thread (1 px dashed,
drawn once, no loop). Answering sends it back down the same path (280 ms).
On phone the Quay deck gains a card that slides in from the top.
- *Calm:* no flight. The Quay card fades in (140 ms opacity), the mooring's
  lantern turns amber in place, the ghost and thread are omitted.

### 3.2 Tide scrub (time travel)
Grab the **Now marker** on the Tide and drag it into the past: the Harbour
re-lights to how it was at that moment (which lanterns were working at 02:10,
which had just finished), and a ghost card above the marker names what
happened there ("Codex finished ctest, 58/58 passed, 02:14"). Release and it
springs back to now (220 ms). Drag right into the future to preview tonight
(schedules glow dotted, meetings as capsules). Phone: hold the Tide pill and
slide sideways; a haptic tick on each event.
- *Calm:* no re-lighting animation; the scrub is a stepped slider that jumps
  event to event, and the same facts show as the "While you were away" and
  "Coming up" lists in the Tide view.

### 3.3 Lantern bloom
Press and hold a lantern (desktop: hover 400 ms, or Space on a focused
lantern) and it **blooms**: the lantern grows to 56 px, a context arc draws
around it (context used, as a stroke length), and four petals fan out at
12 / 3 / 6 / 9 o'clock: **Answer / Open / Stop / Continue in…**. On phone it
is a marking menu: keep the thumb down, slide onto a petal, lift to act.
The last line the agent said sits in a small card beside the bloom.
- *Calm:* the bloom is an ordinary popover menu (same four rows, same order),
  appearing with a 120 ms fade; the context arc is static.

### 3.4 Threads
Agents that talk to each other (tab messaging) or hand off a session
(Continue in another CLI, Continue in a new session) are joined by a **thread**:
a 1.5 px under-rail between their lanterns, in the accent: a riser from each
lamp to a lane under the tab strip, a chevron at the end that received
(redesigned 2026-12-20, `docs/context/lantern_ui.md`), with a small dot
travelling along it once when a message is sent (transform only, 600 ms).
Drag a lantern onto another CLI's lantern to start a hand-off; onto another
mooring to move the chat with its folder.
- *Calm:* the thread is drawn static, no travelling dot; the hand-off is the
  Bloom's "Continue in…" petal (or the menu row), never drag-only.

### 3.5 The Beam
Ctrl+K (desktop) or a pull-down anywhere on the phone's Harbour drops the
**Beam**: a column of light from the top centre, 640 px wide, whose input is
one big line. Scope prefixes are chips you can also type: `#` files, `@` tabs
everywhere, `>` actions and settings, `?` ask Tabby (the assistant). Results
show their lantern or file glyph and their mooring.
- *Calm:* it simply appears (opacity 120 ms), no descent.

Loops allowed at rest (all stop in calm mode, all transform/opacity):
- a working lantern's dotted ring turns (8 s per turn, linear);
- a working lantern's halo breathes (opacity 0.18 to 0.42, 2.4 s, in-out);
- nothing else loops. An asking lantern is still: amber is enough.

## 4. Tokens

All values exact. Names are CSS custom properties the artboards copy as
literals (artboards are inline-styled, so write the hex, but keep these names
in comments where useful).

### 4.1 Colour: Night (dark, default)

| Token | Hex | Use |
| --- | --- | --- |
| `--ground` | `#0D1014` | window ground, the water |
| `--surface-1` | `#141920` | Harbour, Tide, rail |
| `--surface-2` | `#1B222B` | moorings, cards, Stage panes |
| `--surface-3` | `#242D38` | raised: Beam, sheets, menus, hovered card |
| `--chip` | `#242D38` | fill of chips, petals, the active tab pill, idle lantern core, Tide capsules |
| `--hairline` | `#28313D` | dividers |
| `--line` | `#3A4655` | field and frame borders |
| `--text-1` | `#EEF2F6` | primary text |
| `--text-2` | `#B7C1CD` | secondary |
| `--text-3` | `#8B97A5` | meta (≥ 4.5:1 on surface-2) |
| `--accent` | `#9D8CFF` | "moonlight": focus, selection, the primary action, threads |
| `--accent-ink` | `#0D1014` | text on an accent fill |
| `--accent-soft` | `rgba(157,140,255,0.16)` | selection wash |
| `--working` | `#3ED6B0` | agent working (dotted) and done (solid) |
| `--working-soft` | `rgba(62,214,176,0.16)` | lantern core |
| `--asking` | `#FFB43C` | agent asking you, approvals |
| `--asking-ink` | `#1C1300` | text on an amber fill |
| `--asking-soft` | `rgba(255,180,60,0.16)` | Quay card wash |
| `--error` | `#FF6B6B` | interrupted, failed, urgent, fresh mail |
| `--error-soft` | `rgba(255,107,107,0.16)` | |
| `--shell` | `#5AB8FF` | a shell producing output (not an agent) |
| `--idle` | `#6B7685` | idle lantern ring (decor, never text) |
| `--scrim` | `rgba(5,7,10,0.62)` | behind the Beam and sheets |

### 4.2 Colour: Day (light)

| Token | Hex | Use |
| --- | --- | --- |
| `--ground` | `#F3F0E8` | warm paper ground |
| `--surface-1` | `#FAF8F3` | Harbour, Tide, rail |
| `--surface-2` | `#FFFFFF` | moorings, cards, Stage panes |
| `--surface-3` | `#FFFFFF` | raised (separated by elevation, not tone) |
| `--chip` | `#EEEAE1` | chips, petals, active tab pill, idle core, Tide capsules (Day needs it: surface-3 is white) |
| `--hairline` | `#E5DFD3` | |
| `--line` | `#CEC6B6` | |
| `--text-1` | `#1A1D22` | |
| `--text-2` | `#454B55` | |
| `--text-3` | `#5F6672` | |
| `--accent` | `#5B47E0` | |
| `--accent-ink` | `#FFFFFF` | |
| `--accent-soft` | `rgba(91,71,224,0.12)` | |
| `--working` | `#0B7F66` | |
| `--working-soft` | `rgba(11,127,102,0.12)` | |
| `--asking` | `#E89A1C` (fills, rings) / `#8F5300` (amber text) | |
| `--asking-ink` | `#1C1300` | |
| `--asking-soft` | `rgba(232,154,28,0.16)` | |
| `--error` | `#C8302F` | |
| `--error-soft` | `rgba(200,48,47,0.10)` | |
| `--shell` | `#1F6FC8` | |
| `--idle` | `#9AA0A8` | |
| `--scrim` | `rgba(30,26,20,0.38)` | |

The accent is a tweak on every artboard (default `#9D8CFF` Night, `#5B47E0`
Day). State colours are never tweakable.

### 4.3 Type

Google Fonts (one `css2` link):
(The app bundles no web fonts from the network; see the plan`s Fixed decisions for the font stand-ins.)

- **Bricolage Grotesque**: display, project names, screen titles, numbers.
- **Instrument Sans**: all UI text.
- **JetBrains Mono**: code, terminal, branch names, hosts, lantern monograms.

| Step | Desktop px / line / weight | Phone px / line / weight | For |
| --- | --- | --- | --- |
| meta | 11 / 14 / 500 | 13 / 16 / 500 | timestamps, section heads (+0.06em, uppercase only for section heads) |
| label | 12 / 16 / 500 | 14 / 18 / 500 | tab labels, chips, buttons |
| body | 13 / 20 / 400 | 15 / 22 / 400 | chat, rows, card text |
| lead | 15 / 22 / 500 | 17 / 24 / 500 | card titles, the Beam input on phone |
| title | 18 / 24 / 650 Bricolage | 22 / 28 / 650 Bricolage | mooring name in focus, sheet titles |
| heading | 24 / 30 / 700 Bricolage | 28 / 34 / 700 Bricolage | screen titles |
| display | 40 / 44 / 750 Bricolage | 34 / 38 / 750 Bricolage | counts, the clock in the Tide view |
| hero | 120 / 104 / 800 Bricolage, -0.045em | — | the cover only |

Nothing user-readable below 11 px desktop / 13 px phone. Monograms in a
lantern: JetBrains Mono 600, 10 px at 20 px lantern, 12 px at 32, 18 at 56.

### 4.4 Shape, space, elevation

- **Radii (rounded only, never cut):** `r-xs 6` (kbd, inner chips),
  `r-sm 10` (buttons, fields, tab pills), `r-md 14` (cards, Quay cards,
  menus), `r-lg 20` (moorings, panes, the Beam), `r-xl 28` (phone sheets'
  top corners, the phone screen's cards deck), `r-full 999` (lanterns,
  capsules on the Tide, pills).
- **Spacing:** 4 px grid: `4, 8, 12, 16, 20, 24, 32, 40, 56`. Desktop
  gutters 16, phone screen padding 20, card padding 14 / 16.
- **Control heights:** desktop 28 / 32 / 40 (Beam input 52); phone 44 / 52
  (minimum hit 44 × 44, the primary in the thumb zone 52).
- **Elevation** (static shadows only, never animated; animate the element's
  opacity/transform instead):
  - `e0` flat, separated by tone or a hairline;
  - `e1` `0 1px 0 rgba(0,0,0,0.28)` Night / `0 1px 0 rgba(60,45,20,0.08)` Day;
  - `e2` `0 10px 28px -14px rgba(0,0,0,0.65)` / `0 10px 28px -14px rgba(60,45,20,0.22)` (cards that float: Quay, bloom);
  - `e3` `0 28px 70px -28px rgba(0,0,0,0.75)` / `0 28px 70px -28px rgba(60,45,20,0.30)` (Beam, sheets, dialogs).
- **Glow** is never a shadow: it is a sibling element with a
  `radial-gradient(circle, <state> 0%, transparent 68%)` fill whose
  **opacity** animates.

### 4.5 Motion

| Token | Value | For |
| --- | --- | --- |
| `--t-press` | 90 ms | press scale 0.97 |
| `--t-enter` | 140 ms | popover / card fade + 4 px rise |
| `--t-sheet` | 220 ms | sheets, the Beam's descent (translateY -16 px to 0) |
| `--t-dock` | 420 ms | Surfacing (lantern flight) |
| `--t-return` | 280 ms | lantern back to its mooring |
| `--t-breath` | 2400 ms | working halo opacity loop |
| `--t-orbit` | 8000 ms | working ring rotation loop |
| `--ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | enters |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | loops, scrub snap |
| `--ease-dock` | `cubic-bezier(0.34, 1.36, 0.64, 1)` | Surfacing landing (a small overshoot) |

Only `transform` and `opacity` animate. Calm mode: loops removed (the ring is
drawn dotted and still, the halo at 0.32), entries become 120 ms fades,
flights and travelling dots are omitted.

## 5. Core components (draw them identically on both surfaces)

Desktop sizes first, phone in brackets.

### 5.1 Lantern (agent presence)
Sizes: **20** (tab pill, rows, Quay head), **32** (mooring), **56** (Stage
header, bloom, phone chat header). Anatomy, outside in:
1. **Halo**: a circle 1.6× the size, centred, `radial-gradient` of the state
   colour; opacity 0.32 (working, breathing 0.18 to 0.42), 0.45 asking, 0 for
   done / idle / error.
2. **Ring**: SVG circle, stroke 2 px (1.5 px at 20): working = state colour,
   `stroke-dasharray="1.5 4"`, round caps, the SVG rotates; asking = amber
   solid; done = working-green solid; error = red solid; idle = `--idle`
   1 px solid; shell = `--shell`, dotted while producing output, and the whole
   lantern is a **rounded square** (`r-xs` at 20, 10 px at 32) instead of a
   circle, because a shell is not an agent.
3. **Core**: a disc at 62 % of the size, filled with the state's `-soft`
   wash (idle: `--chip`), holding the **monogram** in the state colour
   (idle: `--text-2`): `C` Claude, `X` Codex, `O` OpenCode, `G` Gemini,
   `L` a local Ollama model, `A` Antigravity. Error: the core becomes a
   rounded square (`r-xs`), a shape cue beyond colour.
4. **Marks**: asking = the **flame**, a 6 px (8 at 56) amber dot centred on
   the ring at 12 o'clock with a 2 px ring of the background colour; done and
   unread = a 6 px green dot at 2 o'clock, same outline.
5. **Label** (only in moorings): 11 px [13] `--text-2` under the lantern,
   one line, truncated at 72 px: the tab's name ("ch4 figures").
A lantern is a `<button>` with `aria-label="Claude, ch4 figures, asking"`.

### 5.2 Mooring (project unit)
A rounded berth, `r-lg`, `--surface-2`, 1 px `--hairline`, padding 14 [16].
- **Head**: project name, Bricolage 15/650 [17], then a ⋯ quiet icon button.
- **Meta line**: 11 px [13] `--text-3`, mono for code-ish parts:
  kind (LaTeX / Python / C++ / Notes) · where (`local`, `hpc-login`,
  `container`) with a 6 px lamp (green connected, amber connecting, red down) ·
  branch with the branch SVG glyph (`ch4-results`).
- **Lantern row**: 32 px lanterns, 12 px gap, labels under; shells after a
  hairline, as 20 px rounded squares; a 32 px dashed-ring "+" button at the end
  (New agent tab).
- **Foot** (optional): neutral chips 24 [32]: "3 changed", "synced" /
  "2 to push", "Files", "Git".
- **States**: rest; **focused** = 1.5 px `--accent` border and
  `--surface-3`; **has asking** = nothing extra (the lantern says it; the
  mooring never turns amber); **remote down** = meta lamp red and lanterns at
  60 % opacity behind a "Connect" chip.

### 5.3 Tab pill (Stage tab rail)
Height 32, `r-sm`, padding 0 10, gap 8: lantern 20 + label 12/500 + close
(16 px icon, visible on hover / focus). Rest: transparent, `--text-2`.
Active: `--chip`, `--text-1`, and a 2 px accent bar **under** the label
(inset 10 px from each side, `r-full`). Viewer tabs (PDF, LaTeX, Markdown,
table, image, Mail) show a 16 px stroke file glyph instead of a lantern.

### 5.4 Quay card (needs you)
`r-md`, `--surface-2`, `e2`. Desktop compact 300 × 76 (expands in place to
answer, height to fit); phone full width, 16 px padding, min-height 132.
- **Head row**: lantern 20 + "Claude · phd-thesis" (12/600 `--text-1`, the
  mooring in `--text-3`) + age right ("4 min", meta).
- **Body**: the question or request, 13/20 [15/22] `--text-1`, max 3 lines.
- **Answers**: option chips (height 28 [44], `r-sm`, 1 px `--line`, label
  12 [14]); the agent's recommended option is the accent-filled one; a quiet
  "Type an answer" chip last.
- **Kinds** (one recipe, the wash and ring change): **question** (1 px amber
  ring at 55 %, `--asking-soft` head wash), **approval** (push, print,
  schedule proposal, root write; amber ring, buttons Approve (primary) /
  Reject (quiet danger)), **markup question** (shows page and quote:
  "p. 12 · 'the boundary layer thickens'"), **alert** (red ring at 55 %:
  failed CI, overdue to-do, fresh mail from a flagged sender), **finished**
  (green ring, one button "Seen": done-and-unread turns are on the Quay too,
  after everything amber).
- Order: alerts, questions, approvals, markup, finished; oldest first within.

### 5.5 Quay (the band)
Desktop: a 92 px band under the title bar, `--ground`, cards in a row with
12 px gaps, the count at the left in Bricolage 24 ("3 waiting"), "+2 more"
chip at the right opens the full Quay sheet. Empty: one line in `--text-3`,
"Nothing waits on you." and the band shrinks to 40 px (240 ms, height is the
one non-transform change allowed, done once, not looped; calm: instant).
Phone: a deck at the top of Harbour: front card full, two behind peeking 8 px
each (scale 0.96 / 0.92, opacity 0.7 / 0.45); tap the count to open the Quay
screen.

### 5.6 The Tide
Desktop: 64 px strip along the bottom, `--surface-1`, hairline top. Time runs
left to right, about 6 h past to 12 h ahead; hour ticks (meta, `--text-3`),
the **Now marker** a 2 px `--text-1` line with a 24 px round grip and the
clock ("14:32") above it. Items are capsules (`r-full`, height 18):
- agent turns: a capsule outlined in the state stroke (dotted while working),
  monogram at the start;
- schedules and queued prompts (future): accent, dotted outline, "02:00
  nightly benchmark";
- calendar events: `--chip` fill, a 6 px category lamp, title;
- to-dos due: a 6 px red dot with a label if overdue, neutral if not;
- commits and pushes: 6 px `--text-2` dots on the baseline.
Left end: "While you were away · 7" chip; right end: "Tonight · 4" chip.
Phone: a 44 px Tide pill above the thumb bar showing now ± 3 h; tap opens the
Tide screen, hold-and-slide scrubs.

### 5.7 The Beam (command surface)
640 wide [full width minus 16], `r-lg`, `--surface-3`, `e3`, over `--scrim`.
Input row 52 [56]: search glyph, the input (Instrument 18/500 [17]),
placeholder "Search, run or ask…", kbd hint "Esc". Scope chips under it:
All · `#` Files · `@` Tabs · `>` Actions · `?` Ask Tabby (a chip is a
`role="radio"` button, picked = accent-soft fill + accent text). Result rows
40 [52]: glyph or lantern 20, title 13 [15], mooring/path in meta, the key
hint right. Groups with meta headers: Tabs, Files, Actions, Settings.

### 5.8 Sheets and dialogs
Phone sheet: `--surface-3`, top corners `r-xl` 28, grabber 36 × 5 `--line`
`r-full` 8 px from the top, title 22 Bricolage, close icon button 44 right,
content padding 20, primary action pinned in the thumb zone. Desktop dialog:
`r-lg`, `--surface-3`, `e3`, title 18, max width 560, footer right-aligned
buttons. Enter: opacity + 16 px rise over 220 ms (calm: 120 ms fade).

### 5.9 Buttons and chips
- **Primary**: `--accent` fill, `--accent-ink` text, 600; height 32 [52],
  `r-sm` [14]. One per surface.
- **Default**: `--surface-3`, 1 px `--line`, `--text-1`.
- **Quiet**: no fill at rest, `--text-2`, hover `--surface-3`; `.danger`
  variant text `--error`.
- **Danger**: `--error` fill, white text (Night: `--ground` text).
- **Icon button**: 28 [44] square, `r-sm`, quiet; always `aria-label`.
- **Chip**: height 24 [32, with 44 hit area], `r-full`, `--chip`, no
  border at rest, label 12 [14] `--text-2`; a state shows as a 6 px lamp in the
  chip, never as a coloured chip.
- **Kbd**: mono 11, `r-xs`, 1 px `--line`, padding 1 5.
- Focus ring everywhere: 2 px `--accent`, offset 2.

### 5.10 Icons
Inline stroke SVG, 16 [20] px, stroke 1.6, round caps and joins,
`currentColor`, `aria-hidden="true"`. Needed set: search, plus, close, more,
chevron, branch, folder, file, pdf, terminal, mail, calendar, check-square
(to-do), server (machines), cpu (models), gear, mic, send, pen, highlighter,
eraser, note, undo, shield (VPN), cloud-sync, play, stop, arrow-up-right.
Never emoji or text glyphs for chrome.

## 6. Desktop (3 artboards, 1440 × 900)

Shared frame for all three:
```
┌────────────────────────────────────────────────────────────────────────────────┐ 44  title row
│ (lantern mark) Tabtivity  [Box: Research ▾]   ( ⌕ Search, run or ask…  Ctrl K )   ● VPN  ● hpc-login  ● qwen3  14:32  – □ × │
├────┬───────────────────────────────────────────────────────────────────────────┤
│    │ QUAY  3 waiting  [card][card][card]                               +2 more │ 92
│ R  ├──────────────────┬────────────────────────────────────────────────────────┤
│ A  │ HARBOUR  (280)   │ STAGE                                                  │
│ I  │  moorings        │  tab rail                                              │
│ L  │                  │  panes / splits                                        │
│ 56 │                  │                                                        │
├────┴──────────────────┴────────────────────────────────────────────────────────┤
│ TIDE  ‹away 7›  09 10 11 12 13 ▌14:32▐ 15 16 … 01 02 03  ‹Tonight 4›            │ 64
└────────────────────────────────────────────────────────────────────────────────┘
```
**The rail** (56 px, `--surface-1`): icon buttons 40 with labels in tooltips:
Harbour, Tide (expanded view), Mail (red count when fresh), Calendar, To-do,
Machines, Models, and at the bottom Settings and the Root console (the host
session). The title row's right side holds only the status lamps (VPN,
connected hosts, the loaded local model) as chips with 6 px lamps, the clock
and the window controls. Files and Git are a **drawer** (360 px) that slides
over the Stage's right edge from a mooring's Files / Git chip or Ctrl+B.

### 6.1 `DesktopWorkspace.dc.html` — the daily harbour (interactive)
Purpose: the screen the user lives in; proves the whole metaphor.
- **Quay** (3 waiting, +2 more):
  1. Question, Claude · phd-thesis · 4 min: "Figure 4.3 now plots the
     residuals on a log scale. Keep the linear variant in the appendix too?"
     Options: **Log only** (recommended, primary) · Keep both · Show me first.
  2. Approval, push · phd-thesis: "`ch4-results` → origin · 3 commits" with
     Approve / Reject.
  3. Markup question, OpenCode · attention-paper: "p. 6 · 'sparse heads
     dominate' — one sentence or split in two?"
- **Harbour** (box "Research"), four moorings:
  1. **phd-thesis** · LaTeX · local · `ch4-results` — lanterns: Claude
     "ch4 figures" (asking), Codex "bib cleanup" (done, unread); shell
     "latexmk" (working, square). Foot: "3 changed", "2 to push". Focused.
  2. **lbm-solver** · C++ / CUDA · `hpc-login` (connected) · `perf/tiling` —
     Codex "ctest" (working), OpenCode "kernel docs" (idle), Gemini "profile
     review" (working). Thread between Codex and OpenCode (a tab message).
  3. **attention-paper** · LaTeX · local · `main` — OpenCode "rebuttal"
     (asking, its markup question), Claude "related work" (idle).
  4. **lab-notebook** · Notes · local · `main` — Ollama `qwen3:8b` "weekly
     summary" (done).
- **Stage**: tab rail of phd-thesis: [Claude ch4 figures] [Codex bib cleanup]
  [thesis.pdf] [chapter4.tex] [latexmk]. Split 55 / 45:
  left the **Chat** of Claude "ch4 figures": header with a 56 lantern, "Claude
  · opus · Plan" and facts chips (branch, context 41 %), two user prompts in
  bubbles, flat agent answers, tool rows dim ("Edited figures/fig4_3.py",
  "Ran python figures/fig4_3.py"), the question at the end as an inline Quay
  card, composer at the bottom ("Reply to Claude…", mic, send).
  Right: **thesis.pdf** page 47 drawn with CSS (title "4.3 Convergence", a
  small plot box with axes and a curve as inline SVG, two text paragraphs as
  lines).
- **Tide**: past: Claude turns 11:05–11:40 and 13:58–now (dotted); Codex
  "ctest" 14:10–now (dotted); a commit dot at 12:20; "Group meeting" 10:00–
  11:00 capsule; ahead: "Supervisor call 16:00", "Send chapter 4 draft" to-do
  due Fri (neutral), "nightly benchmark 02:00" (Codex, lbm-solver, dotted
  accent), "warm-up 06:30".
- **Interactive**: click a mooring to focus it (the Stage title follows);
  tab pills switch the Stage's left pane between Claude and Codex chats;
  the Quay's option chips answer (the card leaves, the lantern turns working,
  the count drops); a theme toggle (Night / Day) in the rail; a "Calm motion"
  toggle. Tweaks: accent, theme, calm.

### 6.2 `DesktopTide.dc.html` — time as a dimension (interactive)
Purpose: the expanded Tide (rail's Tide button or Shift+T); replaces Tonight
and "While you were away"; shows Tide scrub.
- Layout: the Quay stays at the top; the Harbour collapses to a 96 px column
  of moorings shown as lantern stacks (the project name 11 px under
  each stack); the body is a large horizontal timeline 00:00 to 08:00
  tomorrow with one **lane per lantern** (rows 40 px: lantern 20 + label at
  left, capsules on the lane), plus lanes for Calendar, To-do, Schedules.
  The Now marker is a tall line with the 40 px Bricolage clock; a scrub
  handle at its foot.
- A left summary card **While you were away** (since 01:12): "Codex finished
  ctest — 58 / 58 passed (02:14)", "Claude stopped: asked about Figure 4.3
  (13:58)", "Pushed `perf/tiling` (12:20)", "2 mails from Supervisor",
  Mark all seen. A right card **Tonight**: "02:00 nightly benchmark ·
  Codex · lbm-solver" (Disable / Send now), "06:30 warm-up · Claude",
  "Prompt chain: rebuttal round 2 (3 prompts queued)", "Thu 14:00 committee
  meeting".
- **Interactive**: a slider (real `<input type="range">` styled as the scrub
  handle) moves the marker over 5 stops; at each stop the lanterns in the
  left column re-light to that moment's state and a ghost card names the
  event. "Back to now" button. Tweaks: accent, theme.

### 6.3 `DesktopBeam.dc.html` — the Beam and a bloom (interactive)
Purpose: the command surface and the Lantern bloom.
- Background: the workspace dimmed behind `--scrim`.
- The Beam, query `fig` typed: scope chips (All picked); groups:
  **Tabs** — Claude "ch4 figures" (asking lantern) · phd-thesis;
  **Files** — `figures/fig4_3.py`, `figures/fig4_3_log.pdf`,
  `chapter4.tex` (line "\\includegraphics{fig4_3_log}");
  **Actions** — "New agent tab in phd-thesis", "Compile chapter4.tex",
  "Open in the phone"; **Ask Tabby** — "How do I make a figure appear on my
  phone?".
- Beside the Beam (right), a **bloom** on Codex "ctest" (lbm-solver): 56 px
  lantern, context arc 63 %, four petals (Answer greyed: nothing asked; Open;
  Stop; Continue in…) and the last line card "41 / 58 tests passed, running
  `test_collision_kernel`".
- **Interactive**: the scope chips switch the result list (All / Files / Tabs /
  Actions / Ask); arrow buttons move the selected row; toggling "Show bloom".
  Tweaks: accent, theme.

## 7. Phone (4 artboards, 390 × 844)

Draw the screen itself, `r-xl` 44 corners optional, no OS status bar.
Thumb zone: the bottom 280 px holds every frequent action. Top 120 px is for
reading (titles, the Quay deck), never for a primary.

**Thumb bar** (every phone screen except Markup): 72 px + safe area,
`--surface-1`, hairline top, five slots: Harbour · Quay (amber count) ·
**Beam** (centre, a raised 56 px accent circle with the search glyph) · Tide ·
Inbox (Mail / Calendar / To-do, red count). Labels 12 px under 24 px icons;
the active slot in `--text-1` with a 4 px accent dot above the icon.

Gestures (always with a visible button doing the same):
- pull down on Harbour = the Beam;
- hold a lantern = bloom (marking menu: slide to a petal, lift);
- swipe a Quay card right = its primary (answer recommended / approve), left
  = later (it moves to the back of the deck);
- swipe the chat header's lantern left / right = the next / previous lantern
  of the same mooring;
- hold the Tide pill and slide = scrub.

### 7.1 `PhoneHarbour.dc.html` — home (interactive)
- Top (reading zone): "Harbour" heading 28 Bricolage, box chip "Research",
  the status line as three chips (VPN on, hpc-login, qwen3 loaded).
- **Quay deck**: front card Claude · phd-thesis asking about Figure 4.3 with
  two 44 px answer chips (Log only · Keep both) and "Open chat"; two cards
  peeking behind ("push ch4-results", "markup p. 6"); count "3 waiting".
- **Moorings** as a vertical list: the same four projects as desktop, each a
  mooring card with 32 px lanterns and labels; lbm-solver shows its host chip
  `hpc-login`; attention-paper's OpenCode lantern has the flame.
- **Tide pill** above the thumb bar: "Now 14:32 · Codex ctest running ·
  next: 16:00 Supervisor call".
- **Interactive**: answer chips resolve the front card (deck advances, count
  drops); tapping a mooring expands it in place (shows its Files / Git /
  New tab chips); a "Pull for the Beam" hint at the top opens a Beam sheet.
  Links: lantern Claude → `PhoneChat.dc.html`; Quay count →
  `PhoneQuay.dc.html`. Tweaks: accent, theme.

### 7.2 `PhoneChat.dc.html` — an agent asking (interactive)
- Header (64 px): back, the 56 px lantern (asking, flame) overlapping the
  header's lower edge, "ch4 figures" 17/600, "Claude · opus · phd-thesis"
  meta; a ⋯ button.
- Transcript: user bubble "Rebuild Figure 4.3 from results/run_17.csv and
  make the convergence readable." (right, `--accent-soft`, `r-md`); flat agent
  answer; dim tool rows ("Read results/run_17.csv", "Edited
  figures/fig4_3.py", "Ran python figures/fig4_3.py"); a thumbnail of the
  figure drawn in SVG; the agent's question.
- **Question dock** above the composer (`--asking-soft`, amber ring): the
  question, three 44 px options stacked full width (Log only — recommended,
  accent fill; Keep both; Show me first) and "Type an answer".
- Facts strip above the composer: model "opus", "Plan", branch
  `ch4-results`, context arc 41 %.
- Composer: 52 px, "Reply to Claude…", mic, send (accent).
- **Interactive**: picking an option posts it as a user bubble, the lantern
  flips to working (dotted ring turning), the dock leaves; "Type an answer"
  focuses the composer. Tweaks: accent, theme.

### 7.3 `PhoneQuay.dc.html` — everything waiting (interactive)
- Heading "Quay" + "5 waiting"; filter chips (All · Questions · Approvals ·
  Markup · Alerts).
- A stack of full-width cards (not a deck here): alert (red) "CI failed on
  `perf/tiling` — 2 tests in test_collision_kernel"; question (Claude,
  Figure 4.3); approval "Push `ch4-results` → origin · 3 commits" (Approve /
  Reject); approval "Print thesis_draft.pdf · pages 1–24 · two-sided"
  (Approve & print / Reject); schedule proposal "Codex wants to run the
  nightly benchmark at 02:00" (Allow / Not tonight); markup question
  (OpenCode, p. 6).
- Each card shows "Swipe right: Approve" as a hint on the first card only.
- **Interactive**: filter chips filter; Approve / Reject / answers remove
  the card with a fade and the count drops; an empty state ("Nothing waits on
  you." with a still, idle lantern) when all are done. Tweaks: accent, theme.

### 7.4 `PhoneMarkup.dc.html` — PDF markup with a pen (interactive)
- Header: back, "Mark up thesis.pdf" 17/600, "stays on this phone until you
  submit" meta, page "47 / 112".
- The page drawn with CSS on a white sheet (paper even in Night), "4.3
  Convergence", text lines, the plot, and existing marks in SVG: a
  highlighter stroke over a phrase, a pen circle round the legend, a note pin
  "use the same colours as Fig. 4.2".
- Agent ask chip floating above the pen bar: "Claude asks about p. 47 ·
  'residual drops below 1e-6' — mark the exact value?" with two 44 px
  answers.
- **Pen bar** in the thumb zone (64 px, `r-lg`, `--surface-3`): pen,
  highlighter, note, eraser, colour swatch, undo; the picked tool lifted
  (accent-soft, accent icon). Below it: "3 marks" chip and the primary
  **Submit to Claude** (52 px).
- **Interactive**: tool buttons switch the picked tool; colour swatch cycles
  three ink colours; Submit shows a "Sent to ch4 figures" confirmation.
  Tweaks: accent, theme.

## 8. File names (the canvas order)

| File | Size | Interactive |
| --- | --- | --- |
| `Main.dc.html` | 1600 × 1100 | yes (theme, calm, surfacing demo) |
| `DesktopWorkspace.dc.html` | 1440 × 900 | yes |
| `DesktopTide.dc.html` | 1440 × 900 | yes |
| `DesktopBeam.dc.html` | 1440 × 900 | yes |
| `PhoneHarbour.dc.html` | 390 × 844 | yes |
| `PhoneChat.dc.html` | 390 × 844 | yes |
| `PhoneQuay.dc.html` | 390 × 844 | yes |
| `PhoneMarkup.dc.html` | 390 × 844 | yes |

## 9. Rules of thumb for the designers

- Tweaks on every artboard: `accent` (color) and `theme` (`night` / `day`);
  optionally `calm` (boolean). Compute the whole palette in `renderVals()`
  from `theme` and expose it as `c.*` (`c.ground`, `c.surface1..3`, `c.chip`,
  `c.hairline`, `c.line`, `c.text1..3`, `c.accent`, `c.accentInk`,
  `c.accentSoft`, `c.working`, `c.workingSoft`, `c.asking`, `c.askingSoft`,
  `c.error`, `c.errorSoft`, `c.shell`, `c.shellSoft`, `c.idle`, `c.e2`;
  copy `palette()`, `lantern()` and `rgba()` from `project/Main.dc.html`), so every
  inline style is `style="background: {{ c.surface2 }}; …"`. The accent
  overrides `c.accent` only.
- Keyframes you may need (put in `<helmet><style>`): `orbit` (rotate 0 to
  360deg), `breath` (opacity 0.18 to 0.42), `rise` (opacity 0 + translateY
  8px to 1 + 0). Under a `.calm` class on the root, set `animation: none`.
- Every state shows by shape too (flame, badge dot, dotted vs solid, square
  core), so a screenshot in grey still reads.
- Real feature names only; the content in §6–7 is the content. Agent CLIs by
  their names; no other products named.
- Contrast: text on `--surface-2` uses `--text-1/2/3` only; amber text uses
  `--asking` in Night and `#8F5300` in Day; never amber text on an amber fill
  (use `--asking-ink`).
