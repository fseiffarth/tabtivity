# Lantern — the alternative interface

Lantern sits beside Classic behind one setting. It **reskins** the existing
app through tokens and mounts its own chrome (lamps, Quay, Beam,
Threads) **only in Lantern mode**; panes, viewers, terminals, dialogs and the
layout tree stay as they are. Spec: `docs/lantern_ui_plan.md` (its Fixed
decisions win over everything, including this page); look and words:
`docs/lantern_ui_concept.md` (§4 tokens, §5.1 the lamp). Build log and
per-step shas: `docs/lantern_ui_handoff.md`.

## The contract

**Classic is untouched.** With `ui_style` unset or `"classic"`, `<html>` has
no `data-ui`/`data-calm`, every Lantern rule is scoped under
`:root[data-ui="lantern"]`, and every Lantern component returns `null`. A new
Lantern rule or component keeps both halves (`LanternLamp.test.tsx` checks the
CSS scoping of every Lantern stylesheet).

**Setting → attributes.** `Settings.ui_style` (`"classic" | "lantern"`) and
`Settings.lantern_calm` (bool), Rust `schema::settings`, both absent by
default. Lantern is the default interface (2026-12-17): only an explicit
`"classic"` is Classic, here, on the phone (`readDesktopUiStyle`) and in the
sidecar's `/status`; the pre-paint cache holds only `"classic"`, and
`useUiStyle` follows the pre-painted root until settings load. `stores/settings.applyUiStyle` puts `data-ui="lantern"` and, with
calm on, `data-calm="on"` on `<html>`; called on load, on a write, and in
other windows through `UI_STYLE_CHANGED_EVENT` (`useCrossWindowAppearance`).
`index.html` pre-paints both from localStorage (`storageDashKey("ui"/"calm")`).

**Components read hooks, never the attribute** (`src/hooks/useUiStyle.ts`):
- `useUiStyle(): "classic" | "lantern"` — render Lantern chrome only under `"lantern"`.
- `useLanternCalm(): boolean` — the switch OR `prefers-reduced-motion` OR
  `[data-software-paint]` (the Linux default) OR `[data-energy-saver="on"]`.
  Use it to skip JS motion (FLIP flights, travelling dots).

**CSS calm.** A Lantern loop stops on
`:root[data-ui="lantern"]:is([data-calm], [data-software-paint], [data-energy-saver="on"])`,
under `@media (prefers-reduced-motion: reduce)`, and on an element marked
`[data-still]` (hidden panes). Only `transform`/`opacity` animate; a glow is a
sibling whose opacity animates, never a blurred `box-shadow`. Match the loop
rule's specificity in the calm rule (see `lantern-lamp.css`).

**Tokens.** `src/styles/lantern-tokens.css`: raw `--ln-*` (surfaces
`--ln-ground`, `--ln-surface-1..3`, `--ln-chip`, `--ln-hairline`, `--ln-line`;
ink `--ln-text-1..3`; `--ln-accent(-ink|-soft)`; states `--ln-working`,
`--ln-asking` (+ `-text` for amber ink), `--ln-error`, `--ln-shell`, `--ln-idle`,
each with `-soft`; `--ln-scrim`; `--ln-e1..3`; `--ln-r-xs|sm|md|lg|xl|full`;
motion `--ln-t-*`, `--ln-ease-*`; `--ln-font-ui|display|mono`). Night by
default, Day when `data-theme` is `light`/`fancy_light`/`light_lavender`
(the Day selector in `lantern-tokens.css` is the one list). Lantern
components read `--ln-*` directly.
- Desktop: `src/styles/lantern.css`, imported last in `styles/index.css`,
  maps the app's own tokens (`--bg-*`, `--text-*`, `--border-*`, `--accent`,
  status hues, radii, shadows, fonts) onto `--ln-*`, so everything reskins.
  The user's accent, corners and Theme Customizer colours are inline on
  `<html>` and keep winning.
- Phone: `mobile-web/src/lantern.css` sets the theme anchors (`--m-n0..4`,
  `--m-accent`, …) from `--ln-*`. The shared CSS (`lantern-tokens.css`,
  `lantern-lamp.css`) is imported from `mobile-web/src/main.tsx` as separate
  modules: an `@import` into a `mobile-web/src/` sheet would run the tokens
  through the phone's colour rewrite (`themeColors.ts`) and loop them. Keep
  literal colours out of `mobile-web/src/lantern.css`.
- Fonts: the bundled Inter Variable and JetBrains Mono only, never a network font.

**Shared model** `src/lib/lantern/` (pure: no store, i18n or Tauri import;
the phone bundles it):
- `lanternLook(state, cli)` → `{ kind, ring, shape, core, mark, moving,
  monogram, stateKey }`. `state` is a roster state
  (`lib/agents/agentRoster.ts` `deriveAgentRosterState`, the phone API's same
  union) or `"shell-busy" | "shell-idle"`; `cli` a registry id, `LOCAL_CLI`
  or `SHELL_CLI`. `stateKey` is `lantern.state.<kind>` for the aria label.
- `tideEvents(inputs, now, window?)` (the phone's Tide pill; the desktop
  strip was removed 2026-12-19) → time-ordered `TideEvent[]` with a
  `target` (`tab` / `schedule` / `calendar` / `todo`). Inputs: turns,
  milestones, `comingUp` (`ComingUpItem` fits), calendar events, to-dos.
  `tideNowIndex` finds Now. Lists and jumps only; no re-lighting.
- `threadPairs(messages, handoffs, now, window?)` → undirected pairs (`TabMessage`
  fits; messages ≤ 10 min, hand-offs any age, `fresh` for the one dot,
  `toA`/`toB` for the ends that received: the arrowheads); `threadStrength`
  (0.9 fresh, else 0.6 → 0.25 across the window).
  Hand-offs come from `stores/lanternHandoffs` (desktop, in memory, written by
  `CliHandoffDialog`).
- Desktop-only pure models sit beside them, not re-exported from `index.ts`:
  `quay`, `bloom`, `beam`, `threadLayout`, `rollup`. The phone
  keeps its own (`mobile-web/src/components/lantern/`: `quayOrder`, `bloom`,
  `tidePhone`) because its inputs are the phone API's rows; both feed the
  shared `lanternLook`/`tideEvents`.

**The lamp** `src/components/lantern/LanternLamp.tsx` + `src/styles/lantern-lamp.css`:
`<LanternLamp look={lanternLook(state, cli)} size={20|32|56} label={t(…)} />`;
a `span role="img"` unless it has `onClick` or `as="button"`; `still` holds
its loops; forwards a ref (flights measure it); `--ln-lamp-bg` is the surface
the marks are outlined against. Same component on both builds.

## Where the chrome hooks in

Every Lantern element renders only under `useUiStyle() === "lantern"` (desktop)
or `usePhoneLantern().lantern` (phone) and returns `null` otherwise; its CSS
sits in `styles/lantern-chrome.css` (desktop, last `@import`) or
`mobile-web/src/lantern.css` (phone), every selector under
`:root[data-ui="lantern"]`.

Desktop (step B), each a branch inside an existing component:
- Tab lamps: `TabBar` `TabItem` and `DetachedCenterPanel`'s strip swap
  `TabStatusMark` for `TabLamp` on agent, local-agent and shell tabs
  (`components/lantern/tabLantern.ts` `isLampTab`, `useTabLantern`). The
  lamp carries `data-ln-pty`, which Surfacing and Threads find it by.
- Project lamp: `ProjectPill` mounts `ProjectLamp` (`rollupLantern`).
- `AppShell`: `LanternThreads` after `.app-body`; `HeaderBar` mounts
  `header/NeedYouButton`. Both hold their reads while the document is hidden
  (`useDocumentVisible`). `LanternQuay` is **no longer mounted** (the desktop
  redesign merged it into the top bar, `docs/ui_redesign_plan.md` step 5); the
  component stays until the user has tried the Inbox, then it goes, with the
  Surfacing flight that only it fed. What is said of the Quay below holds for
  the component alone.
- Threads are an under-rail (2026-12-20 redesign; canvas
  <https://claude.ai/artifact/UiUDPwrLtFPAXJTASfMMjo>). The arc it replaced
  climbed by 12 % of its span and so crossed the Quay row as if it joined
  those chips, struck through text, had no direction and landed every thread
  on one lamp centre. Now `threadLayout.layoutRails`: risers from 1 px under
  each lamp to lanes 4 px apart under the strip's bottom edge (`lampPlacement`
  `base`; the upper strip when the ends sit in different rows). The shortest
  span takes the lane nearest the tabs, so nested threads never cross, and a
  shared lamp gives each rail its own port 4 px apart. A lamp scrolled out of
  its strip is stood in for by that side's `.tab-scroll-btn` (the counted
  chevron); the thread is skipped when both ends are hidden. Hover: pointing at
  a `.tab` focuses its threads (`data-focus`/`data-focused`, others at
  15 %) and sets `data-ln-thread-partner` on the partner lamps (a static
  ring). The rails' 5 px transparent `.ln-thread-hit` strokes are the
  overlay's only pointer target (they swallow clicks in that band) and open
  `ThreadCard`, which uses the tab hover card's frame but takes the pointer:
  it lists every kept message of the pair and unfolds one on click. The card
  survives the way from the rail into it (`CARD_GRACE_MS`), and with a card
  open another rail takes over only when rested on (`CARD_SWITCH_MS`), since
  the lanes below lie on that way.
- The Quay is one ~30 px row on the header's surface (the header hands it its
  seam): each item a chip with its lamp, one line, the age and one action
  (`quay.ts` `quayPrimary`); the line opens the whole card as a
  `ContextMenuPortal` popover. With nothing waiting only the count chip stays:
  it is the rail's only way in from a project.
- The Beam: `CommandPalette` reads `parseBeam` (`lib/lantern/beam`); Classic
  parses only `#` and `@`. `?` goes through `lantern/beamAsk`.
- Shared actions the chrome reuses: `AlertsMenu` `openAlertTarget`,
  `RootRail` `RootRailPopover` (the Quay's full rail), `CockpitRoster`
  `jumpToRow`, `CliHandoffDialog` (also writes `lanternHandoffs`).
- The side panel's dock is shared by both styles (`styles/side-dock.css`): the
  edge rail is the one view switcher and the heading holds the view's name and
  actions. Lantern joins heading and project row into one header and rounds the
  rows (`lantern-chrome.css`).
- Pane focus (`components/layout/paneWorkspace.ts`,
  `tabs/PaneLayoutButton.tsx`) is shared by both styles, Lantern look in
  `lantern-chrome.css`; only the narrow-window dock borrowing (`compact`) is
  Classic-only. Focus leaves the Quay (window chrome) in place.
- The bloom (`useLanternBloom`) spreads handlers on a lamp and renders its
  surface beside it; calm opens the same rows as a `ContextMenuPortal` menu.

Phone (step C):
- `usePhoneLantern()` (`components/lantern/phoneLantern.ts`) follows the
  root's `data-ui`/`data-calm` live; `tabLook`/`tabCli` turn a phone tab row
  into a `lanternLook` (the CLI id from the registry label, so its colour
  matches the desktop's); `tabGlyphKind` picks the tab-kind symbol
  (`TabLampGlyph`) every phone lamp draws in its core, as the desktop's do.
- `NeedsYou` takes a `lantern` prop and draws its rows as `QuayDeck`;
  `Home` adds `MooringLamps`, `TidePill` and the bloom; `Terminal`'s header
  carries the 56 px lamp. Home passes the Lantern props only under Lantern,
  so a Classic render calls nothing new.
- Every lamp sits in `LampButton` (≥ 44 px target).

Shared rules:
- Strings go inside `// lantern.desktop` … `end` or `// lantern.phone` …
  `end` at the end of every `src/lib/i18n/*.ts`; untested rows in the same
  blocks of `src/lib/untested.ts`, ids under `lantern.`.
- Data comes from what exists (Fixed decision 9); the phone API carries no
  raw ids or paths — a feature that would need them is flagged, not added.
