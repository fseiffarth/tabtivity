# Lantern: an alternative interface beside Classic

Status: planned 2026-12-06. The design concept is `docs/lantern_ui_concept.md`;
the clickable mock-ups are on the design canvas "Tabtivity reimagined — phone +
desktop UI concept" (the session's link). Where the concept and this plan
differ, **this plan's Fixed decisions win**.

## Fixed decisions (user, 2026-12-06; reviewers may not undo these)

1. **Depth: skin + Lantern chrome.** Lantern restyles the existing app through
   tokens (colour, type, radii, motion) and mounts new chrome *only in Lantern
   mode*: lantern lamps on agent tabs and projects, the **Quay** band
   (everything waiting on you), the **Tide** strip (timeline), the command
   palette restyled and scoped as the **Beam**. Panes, viewers, terminals,
   dialogs, settings and the layout tree stay as they are. No new shell, no
   second copy of AppShell/HeaderBar/TabBar: the chrome extends the existing
   components (`feedback: no redundant variants`).
2. **Toggle, per device.** Desktop: Settings → Appearance, an "Interface"
   row, `.seg` with Classic / Lantern, persisted as `Settings::ui_style`
   (`"classic" | "lantern"`, absent = classic). Phone: its own choice beside
   the phone's theme picker, `"desktop" | "classic" | "lantern"`, default
   `"desktop"` = follow the desktop, the way `mobile-web/src/theme.ts` works
   (the desktop reports `ui_style` in `/status` next to `color_scheme`).
3. **Gate: a plain setting + the Untested pill**, default Classic. No
   experimental flag. Every new user-visible Lantern element gets an
   `UntestedTag` row in `src/lib/untested.ts` (ids under `lantern.`).
4. **Signature moves in v1, all four** (plus lamps and the Beam):
   - **Surfacing**: an agent that starts asking flies its lamp to its Quay card.
   - **Lantern bloom**: press-and-hold (desktop also a context key, phone a tap)
     on a lamp opens Answer / Open / Stop / Continue in… — existing actions only.
   - **Tide scrub**: a timeline of past turns, schedules, meetings and due
     to-dos to drag through; v1 **lists and jumps to** events, it does **not**
     re-light past agent states.
   - **Threads**: a line between agents that messaged each other
     (`stores/tabMessages.ts`) or handed a session off.
5. **Calm mode.** Lantern has a "Calm motion" switch (desktop
   `Settings::lantern_calm`, phone a local choice), and calm is also forced by
   `prefers-reduced-motion` and by `[data-software-paint]`. Calm removes
   loops, flights and travelling dots (rings drawn dotted and still).
6. **Night / Day follow the theme.** Lantern has no theme list of its own:
   a dark current theme paints Lantern Night, a light one Lantern Day (the
   phone the same off its own theme). Tokens in concept §4.1/§4.2.
7. **Fonts: no new dependency.** The concept's Bricolage Grotesque /
   Instrument Sans are not bundled; Lantern uses the bundled Inter Variable
   (display steps at 650–750 weight, -0.02em tracking) and JetBrains Mono.
   No network fonts ever.
8. **State never by hue alone**: ring shape + motion carry it (concept §5.1);
   amber = asking, red = error/urgent, as today.
9. **Data and actions come from what exists.** Lamp state =
   `lib/agents/agentRoster.ts` `deriveAgentRosterState`; the Quay =
   `lib/cockpit/decisions.ts` / `useDecisionsFor` and the CockpitRail cards'
   own actions; the Tide = `lib/cockpit/tonight.ts` (coming up), calendar and
   to-do stores, past agent turns; Threads = `stores/tabMessages.ts`.
   The phone uses what its API already returns (`needsYouGroups.ts`,
   activity, calendar, to-do). **No new backend surface except `ui_style` /
   `lantern_calm` in settings and `/status`.** If a phone feature needs data
   the browser API does not carry (threads, likely), it is left out of v1 and
   written under "Flagged for user" — never add raw ids/paths to the phone
   API (`services::mobile_control` invariant).
10. **Performance**: only `transform`/`opacity` animate; no animated blurred
    `box-shadow`; glow is a sibling element whose opacity animates; every loop
    stops under `[data-software-paint]` and in hidden panes.
11. **Classic is untouched**: with `ui_style` absent or `classic`, the DOM and
    CSS the user sees today must be identical (all Lantern CSS is scoped under
    `[data-ui="lantern"]`, all Lantern components return `null` in Classic).

## Steps

### A. Foundation (the contract)
- A1 `ui_style` + `lantern_calm`: `src-tauri/src/schema/settings.rs` fields
  (Option, absent = classic / off), round-trip tests; `src/types` Settings;
  `stores/settings.ts` applies `data-ui="lantern"` and `data-calm` on
  `<html>` wherever `applyTheme` runs (main window and popouts/detached
  windows); emits a change event so other windows follow, like the theme.
- A2 Settings → Appearance: "Interface" row (`.seg` Classic / Lantern) and,
  when Lantern, "Calm motion"; i18n keys (`settings.uiStyle*`) in `en.ts` and
  every dictionary the i18n tests require; `UntestedTag` rows.
- A3 `services::mobile_control` `/status` gains `ui_style`; phone
  `mobile-web/src/uiStyle.ts` (mirror of `theme.ts`: read/write/resolve,
  default follows desktop), picker beside the phone theme picker, sets
  `data-ui` (+ calm) on the phone's root.
- A4 Tokens: `src/styles/lantern-tokens.css` (raw `--ln-*` Night/Day values,
  motion, radii, elevation; scoped `[data-ui="lantern"]`), imported by both
  builds. `src/styles/lantern.css` (appended last in `src/styles/index.css`)
  maps the desktop's existing tokens (`--bg-*`, `--text-*`, `--border-*`,
  accent, radii, type tokens) to Lantern; `mobile-web/src/lantern.css` maps the
  phone's. Theme Customizer overrides keep winning.
- A5 Shared pure model `src/lib/lantern/` with unit tests: `lanternLook(state,
  cli)` → `{kind, ring, monogram, label}`; `tideEvents(inputs, now)` → sorted
  `{at, kind, title, target}`; `threadPairs(messages, handoffs, now)`. No
  store or i18n imports (the phone imports it).
- A6 `src/components/lantern/LanternLamp.tsx` + `src/styles/lantern-lamp.css`:
  the one lamp (sizes 20/32/56, ring per kind, halo sibling, monogram,
  `aria-label` passed in, no store/i18n import) used by both builds.
- A7 Section anchors in the hot files so B and C append without colliding:
  in `en.ts` (and each dictionary) a `// lantern.desktop` and a
  `// lantern.phone` block, in `untested.ts` the same two blocks.
  `docs/context/lantern_ui.md` (one page: what Lantern is, where it hooks in,
  the Fixed decisions) and filemap rows for new files.

### B. Desktop chrome (after A is on develop)
- B1 Lamps on agent tabs (`tabs/TabBar.tsx`, popout strips) and on projects
  in the project strip; the Classic status dot hidden only in Lantern.
- B2 The Quay band under the header: `useDecisionsFor` items as Quay cards
  reusing the CockpitRail cards' actions (answer, approve, open); count chip
  "N waiting · M alert"; folds to one quiet line when empty; hidden panes and
  hidden windows don't render it.
- B3 Surfacing (FLIP: lamp rect → card rect, transform/opacity, `--t-dock`);
  off in calm.
- B4 Bloom on a lamp (hold 450 ms, `ContextMenu` key, or right click): four
  petals → existing actions (focus tab / reader answer, interrupt, CLI handoff);
  calm or keyboard opens the same items as a `ContextMenuPortal` menu.
- B5 The Beam: `CommandPalette` in Lantern gets the Lantern look and prefix
  scopes `#` files, `@` tabs, `>` actions, `?` Tabby — on the one palette, no
  fork; Classic palette unchanged.
- B6 The Tide: a strip at the window's bottom edge (Lantern only) from
  `tideEvents`; a range input scrubs between events, a caption names the one
  under the marker, Enter/click jumps (focus tab, open calendar/to-do/schedule);
  "Now" returns. No re-lighting of past states.
- B7 Threads: an SVG overlay over the tab/project strip joining two lamps
  from `threadPairs` (recent messages ≤ 10 min, handoffs); a travelling dot
  only out of calm; a Quay card that came from a message shows a "from …" chip.

### C. Phone (after A is on develop; parallel with B)
- C1 Lantern skin of every phone screen through `mobile-web/src/lantern.css`.
- C2 Home in Lantern: the Quay deck at the top (from `needsYouGroups.ts`,
  answering through the existing actions, "Later" sends a card back), projects
  as moorings with lamps, the Tide pill (range input over the events the phone
  already has) — the existing Home sections stay reachable.
- C3 Bloom on lamp tap (Open / Answer / Stop / Continue in… where the phone
  already offers each).
- C4 Surfacing on the deck (lamp flight into the front card); off in calm.
- C5 Chat screen header with the 56 px lamp; question dock restyled.
- C6 Threads only if the API already carries the data; otherwise flagged.

## Organisation

Shape: **contract first, then two disjoint implementers in parallel**, then a
final review. The user capped this run at **three Opus subagents**.

| Agent | Step | Files (main) | When |
| --- | --- | --- | --- |
| 1 Foundation | A1–A7 | `schema/settings.rs`, `mobile_control` status, `stores/settings.ts`, `SettingsPanel.tsx`, i18n, `untested.ts`, `src/lib/lantern/`, `src/components/lantern/`, `src/styles/lantern*.css`, `mobile-web/src/{uiStyle.ts,lantern.css}`, phone theme picker | first |
| 2 Desktop | B1–B7 | `tabs/TabBar.tsx`, `ProjectSwitcher.tsx`, new `src/components/lantern/*` (Quay, Tide, Bloom, Threads), `CommandPalette.tsx`, `AppShell.tsx` mount points | after A lands |
| 3 Phone | C1–C6 | `mobile-web/src/screens/{Home,Terminal}.tsx`, new `mobile-web/src/components/lantern/*`, `mobile-web/src/lantern.css` | after A lands, parallel with 2 |
| 1 again | final review | the whole range | after 2 and 3 land |

- Each implementer works in its own worktree, first `git reset --hard develop`
  (worktrees start at `origin/main`), `cp -al` the main checkout's
  `node_modules`, implements only its step, commits green in plan-step-sized
  commits, runs `scripts/gates-job.sh`, and writes `docs/lantern_ui_handoff.md`
  (its own section: shas, choices, gotchas, gate status + test counts,
  "Flagged for user").
- Hot files: B writes only inside the `// lantern.desktop` blocks, C only
  inside `// lantern.phone`. Filemap rows go in the handoff; the main agent
  applies them at landing.
- The main agent lands each branch into develop (private index + update-ref,
  other sessions are active), runs `backend:stale` after A.
- Final review (agent 1, resumed): cross-step integration, Classic untouched,
  i18n keys, `UntestedTag` rows, filemap rows, brand-check, privacy-check;
  confirmed bugs only, each with a regression test; design objections go to
  "Flagged for user".

## Click-through for the user (never run live by agents)
Settings → Appearance → Interface: Lantern. Check: lamps on agent tabs; an
agent asking surfaces to the Quay; answer from the Quay; hold a lamp → bloom;
Ctrl+K → the Beam with `#`, `@`, `>`, `?`; scrub the Tide and jump; two agents
messaging draw a thread; Calm motion stops every loop; back to Classic looks
exactly as before. Phone: theme sheet → Interface: Lantern (or follow desktop).
