# Lantern UI — hand-off

Plan: `docs/lantern_ui_plan.md`. Contract (keep current): `docs/context/lantern_ui.md`.
Each step appends its own section.

## A. Foundation

Branch `worktree-agent-abe27f4df98064f5f` (based on develop `c3bbc272a`).

| Commit | Step |
| --- | --- |
| `b2fd7f2b8` | A1 — `ui_style` / `lantern_calm`, `applyUiStyle`, cross-window event, pre-paint, `useUiStyle` / `useLanternCalm` |
| `e3632b0bc` | A5 — `src/lib/lantern/` model + tests |
| `23469db61` | A4 + A6 — tokens, desktop + phone skins, `LanternLamp` + CSS + tests |
| `8adafbe38` | A2 + A3 — Settings row, phone picker, `/status ui_style`, i18n, Untested rows, A7 anchor blocks |
| `98f29168f` | A1 fix — clippy (`contains_key`) |
| (A7 commit) | A7 — `docs/context/lantern_ui.md`, filemap rows, this hand-off |

### Contract for B (desktop) and C (phone)

Exports (all exact names):
- `src/types`: `UiStyle = "classic" | "lantern"`, `UI_STYLES`, `Settings.ui_style?`, `Settings.lantern_calm?`.
- `src/stores/settings`: `applyUiStyle(style, calm)`, `normalizeUiStyle(v)`, `UI_STYLE_CHANGED_EVENT`, `UiStylePayload`.
- `src/hooks/useUiStyle`: `useUiStyle(): UiStyle`, `useLanternCalm(): boolean`.
- `src/lib/lantern` (index re-exports `look`, `tide`, `threads`): `lanternLook`, `lanternMonogram`, `lanternPaint`, `LANTERN_KINDS`, `LANTERN_DAY_THEMES`, `SHELL_CLI`, `LOCAL_CLI`, types `LanternState`, `LanternKind`, `LanternRing`, `LanternLook`, `LanternStateKey`; `tideEvents`, `tideNowIndex`, `TIDE_PAST_MS`, `TIDE_AHEAD_MS`, types `TideEvent`, `TideKind`, `TideTarget`, `TideInputs` (+ `TideTurnInput`, `TideMilestoneInput`, `TideComingUpInput`, `TideCalendarInput`, `TideTodoInput`), `TideWindow`; `threadPairs`, `THREAD_MESSAGE_MS`, `THREAD_FRESH_MS`, types `ThreadPair`, `ThreadMessageInput`, `ThreadHandoffInput`, `ThreadWindow`.
- `src/components/lantern/LanternLamp`: `LanternLamp` (forwardRef), `LanternLampProps`, `LanternLampSize`. Props: `look`, `size` (20 default / 32 / 56), `label` (translated), `as`, `still`, plus any HTML attribute (pointer handlers for the bloom hold).
- `mobile-web/src/uiStyle`: `readPhoneUiStyle`, `readDesktopUiStyle`, `resolvePhoneUiStyle`, `applyPhoneUiStyle`, `setPhoneUiStyle`, `readLanternCalm`, `setLanternCalm`, `noteDesktopUiStyle`, `phoneLanternCalm`, `PHONE_UI_STYLES`.

Attributes on `<html>`: `data-ui="lantern"`, `data-calm="on"` (the user's switch only); both absent in Classic.
Loops stop on `:root[data-ui="lantern"]:is([data-calm], [data-software-paint], [data-energy-saver="on"])`, `@media (prefers-reduced-motion: reduce)` and `[data-still]`.

CSS custom properties: `--ln-*` in `src/styles/lantern-tokens.css` (listed in the context doc); lamp locals `--ln-lamp-c`, `--ln-lamp-soft`, `--ln-lamp-ink`, `--ln-lamp-bg` (set by a host on another surface), `--ln-lamp-size`.

Anchor blocks (append only inside, never above or below):
- every `src/lib/i18n/{en,de,es,fr,it}.ts`, at the end: `// lantern.desktop` … `// lantern.desktop end`, `// lantern.phone` … `// lantern.phone end` (the phone shares these dictionaries; there is no separate phone dictionary);
- `src/lib/untested.ts`, end of `UNTESTED`: the same two blocks. Rows need a call site (`UntestedRegistry` test fails on an unused row).

### Choices
- The Interface row sits in Settings → **General**, under Theme: there is no "Appearance" page; the theme lives in General.
- `/status` reports `ui_style` only; the phone's calm is its own flag (`lanternCalm`), not the desktop's.
- `useLanternCalm` observes `data-software-paint` and `data-energy-saver` on the root (MutationObserver) rather than re-deriving them, so it agrees with the CSS. `[data-blurred]` / fast mode already pause every animation globally.
- Night/Day keys off the resolved `data-theme` id (`light`, `fancy_light`, `light_lavender` = Day). A Theme Customizer palette that turns a dark theme light still paints Night.
- Desktop map selector `:root[data-ui="lantern"]` (0,2,0) beats every theme block; phone map `html:root[data-ui="lantern"]` (0,2,1) beats `:root[data-theme]` (0,2,0) regardless of bundle order.
- Phone tone curve: n0 = ground, n1 = surface-2 in both paints, so Day gets paper ground and white cards although a light theme's curve otherwise runs white page / tinted cards.
- `lanternLook` reads an unknown state as idle; a shell is `cli = SHELL_CLI` (or state `shell-busy` / `shell-idle`), square, and its ring does not rotate (only its halo breathes).
- `threadPairs` keeps hand-offs at any age: the caller decides which to pass.

### Gotchas
- Never `@import` the shared CSS into a `mobile-web/src/` sheet: the phone's PostCSS colour rewrite (`themeColors.ts`) keys off the importing file and would rewrite `--ln-*` literals into mixes of the anchors set from them (a cycle). Import shared CSS from `main.tsx`; keep `mobile-web/src/lantern.css` free of literal colours (tested).
- CSS invariant tests scan the whole desktop corpus (`readAppStylesheet`): use `cursor: var(--cur-pointer, pointer)`, never a bare cursor keyword; never add `--glass-elevated` / `--glass-panel: rgba(` declarations (counted); a `--text-primary: var(--x)` outside a theme block counts as a subtree remap (`ThemeVars.test.ts` now exempts `ln-*`).
- A calm rule must match or beat the loop rule's specificity and come after it.
- No hand-off record exists anywhere (`cliHandoff.ts` returns none): B7 must capture `{fromTab, toTab, at}` when it opens the continued tab.
- `TabMessage.fromTab/toTab` are tab ids; lamps keyed by PTY id need a map.
- Tests that mock `stores/settings` partially must add `applyUiStyle` (see `CrossWindowAppearance.test.tsx`).
- The post-commit hook prints "EMBEDDED MOBILE PWA IS STALE" about the running app; it is not about the worktree.

### Gates
`scripts/gates.sh --base develop` (whole branch, after `98f29168f`): all selected gates PASS — brand, whitespace, lint (no new warnings), clippy ×3, build, vitest (`--changed`), `cargo test -p tabtivity -p app-serverd`, the daemon build's test. The first run failed clippy once (`unnecessary_get_then_check` in the new settings test), fixed in `98f29168f`.
Full vitest on the branch: **14459 tests, 1360 files, all passing**; the four new files add 36 tests, so develop's suite is the remaining 14423 in 1356 files (derived, not run separately on develop). New Rust tests: `the_lantern_fields_round_trip_and_stay_absent_when_unset`, `status_reports_the_desktop_interface_for_a_phone_that_follows_it`. Not run live.

### Filemap rows applied
`docs/filemap_frontend.md`: `mobile-web/src/uiStyle.ts` + `components/UiStylePicker.tsx` + `lantern.css`; `hooks/useUiStyle.ts`; `lib/lantern/`; `components/lantern/LanternLamp.tsx`; `styles/lantern-tokens.css` + `lantern.css` + `lantern-lamp.css`; `hooks/useCrossWindowAppearance.ts` row now names the interface.

### Flagged for user
- **Phone fonts**: the phone bundles no Inter / JetBrains Mono today (it names `Inter` from the system). Fixed decision 7 says bundled fonts only; bundling them into the phone would add roughly 0.3–0.5 MB of woff2 to the baked binary. Lantern on the phone currently uses the same stack as Classic (Inter if installed, else the system UI font). Decide whether to bundle.
- **Phone `theme-color` / splash** still follow the phone theme's Classic page colour under Lantern (`pageColors.ts`); C1 may want Lantern ground colours there.
- **Terminals** keep their theme palette under Lantern (Fixed decision 1 keeps terminals as they are), so a terminal's background is the theme's, not `--ln-ground`.
- **Threads on the phone**: the phone API carries no tab-messaging or hand-off data; per Fixed decision 9, C6 is likely left out.
- **Settings search** finds Calm motion while Classic is on, where the row is hidden (it appears only under Lantern); the link falls back to the page.
- Never run live; the click-through is the plan's.

## B. Desktop

Steps B1–B7 on `worktree-agent-a1f837d145eca89cd`, on top of `576b484bd`. Every Lantern component returns `null` in Classic (tested together in `LanternChrome.test.tsx`), and every rule in `styles/lantern-chrome.css` starts `:root[data-ui="lantern"]`. Classic DOM changes only where a `useUiStyle()` branch picks the Lantern element instead.

| Step | Sha | What |
| --- | --- | --- |
| B1 | `718efccb3` | Lamps on agent/shell tabs (TabBar, popout strip `DetachedCenterPanel`) replace `TabStatusMark`; a project pill's rolled-up lamp. Also every pure model file for B2–B7 and its tests. |
| B2 | `f3b18593e` | The Quay band under the header (`LanternQuay`, after `<HeaderBar />` in AppShell). |
| B3 | `d5394a5d3` | Surfacing: a FLIP of the card's lamp from the tab's lamp, plus a card fade (`useSurfacing`). |
| B4 | `15223b402` | The bloom on tab and Quay lamps (`LanternBloom`). |
| B5 | `128b290fd` | The Beam: `CommandPalette` in Lantern dress, plus the `>` and `?` scopes (`beamAsk`). |
| B6 | `e0e688db8` | The Tide strip after `.app-body` (`LanternTide`). |
| B7 | `af40ef3c7` | Threads overlay (`LanternThreads`), the hand-off record (`stores/lanternHandoffs`, written by `CliHandoffDialog`), and the Quay "from …" chip. |
| fix | `59b096e49` | Settings mocks in three AppShell-rendering suites export `normalizeUiStyle`. |

### Choices
- **Quay contents.** The Quay builds its cards from `useDecisionsFor` with `extras {push: [], schedules, markup: []}`:
  - Push requests and markup asks stay in the full-rail popover, opened from the count chip (`RootRailPopover`, now exported), because each needs its own backend or git reads.
  - Alerts show only at severity overdue or now.
  - Cards are sorted by kind (alert, question, approval, markup, finished), then by age. Five cards show, then a "+N more" chip.
- **Hidden windows.** The Quay and the Tide stay mounted but are held (`data-held`, nothing read) while the document is hidden (`useDocumentVisible`). Threads unmount.
- **Tab lamps** replace the status mark only for agent, local-agent and shell tabs; other kinds keep `TabStatusMark`. The tab's Classic status-ring class stays on the tab.
- **Surfacing** leaves out the concept's ghost ring and amber thread: one transform FLIP (420 ms, dock easing) and a 140 ms card fade. Under calm the flight is dropped and the fade becomes 120 ms. On the CPU paint path and in Energy Saver there is no motion at all.
- **Bloom actions.** Answer and Open go to the tab (`jumpToRow`). Stop is the terminal's Escape interrupt (`noteUserInput` + `writePtyInput` ESC), offered only while a turn is working. Continue in… opens `CliHandoffDialog` and is disabled while working.
- **Bloom triggers.**
  - The hold is watched on `window` (pointerup, pointercancel, pointermove beyond the 6 px slop), because the tab's drag can capture the pointer.
  - Presses inside the bloom stop at a `display: contents` host, so they never reach the tab behind it.
  - The keyboard form (the ContextMenu key or Shift+F10) works only on the focusable Quay lamps. A tab lamp is a span, and on tabs the tab's own context menu stays the keyboard route.
- **The Beam** is the one palette.
  - Classic still parses only `#` and `@`, with the same class, placeholder and marks.
  - `>` lists the Actions and Settings groups.
  - `?` is a single row that opens the assistant and sends the question to the chat its view shows (else the newest). With no chat yet, or with the AI switch off, it only opens the panel.
  - `?` is offered only while the assistant's experimental flag is on.
  - Lamps on Beam rows are a snapshot taken when the palette opens, like the Classic marks.
- **The Tide** shows only events, from these sources:
  - Turns: working now, or finished at `lastDoneByTab`.
  - Agent milestones from `cockpitMeta`.
  - Schedules and warm-ups, from the cockpit's loaders and Tonight builders.
  - Timed calendar events and dated to-dos, from `useAlertsFeed`. A date-only due counts as 23:59 that day; all-day events are left out.

  Keys: ←/→ step with `tideStep`, Enter or Go jumps, Escape or Now returns. A 60 s clock runs while the strip is mounted. Nothing animates.
- **Threads.**
  - Messages count for 10 min, hand-offs for 30 min (the newest 20, in memory only).
  - Only the shown project's lamps that are on screen are joined.
  - Lines are re-measured after renders that change pairs or tabs, and on resize and capture-scroll, at most once per frame. They are not re-measured on other layout moves, such as a side panel resize that does not scroll.
  - A fresh message (≤ 5 s old) plays its dot once (600 ms, transform keyframes), never under calm.
  - Hand-off lines are dashed.

### Gotchas
- **Corpus tests.** `CursorPacks.test.ts` refuses a bare `cursor: default`; use `var(--cur-default, default)`. Commits B4 and B5 carried one bare `cursor: default`, fixed in B6. The theme suite fails at `15223b402` and `128b290fd` alone.
- **Intermediate commits are not green.** From B2 through B7, the three AppShell-rendering suites fail; `59b096e49` fixes them. Squash or keep the commits together.
- **Hold timing.** `useLanternBloom` must not cancel on the tab's pointer capture: its listeners are window capture listeners, removed on release.
- **Tests.** Tests that render `CliHandoffDialog` with a mocked `addTabToScope` must return a tab; the dialog now reads `.key` for the hand-off record.
- **Worktree guard.** The isolation guard refuses heredocs with quotes and chained `git add && git commit`. Commit with `git commit -F <file>`.

### Gates
`scripts/gates-job.sh start --base 576b484bd` (whole of B, after `59b096e49`): all selected gates PASS (brand, whitespace, lint, build, vitest `--changed`); no Rust change, so clippy and cargo were skipped.
- **First run failed.** 40 tests in `AppShellClose`, `AppShellExperimentalMigration` and `SidePanelEdgeRail` failed because their hand-made `stores/settings` mocks lacked `normalizeUiStyle`, which `useUiStyle` needs now that AppShell mounts Lantern chrome. Fixed in `59b096e49`.
- **Full vitest:** **14510 tests, 1363 files, all passing**, up from 14459 / 1360: 51 new tests in 3 new files plus additions to `CliHandoffDialog.test.tsx`.
- New lint warnings: none in the touched files.
- Not run live.

### Filemap rows (for `docs/filemap_frontend.md`, not applied)
- `src/lib/lantern/{quay,bloom,beam,tideScrub,threadLayout,rollup}.ts` — Pure desktop models: Quay card order and count, bloom actions and petal geometry, Beam prefix parsing, Tide scrub steps and ticks, thread curves and FLIP maths, and a project's rolled-up lamp. Not exported from `index.ts`.
- `src/components/lantern/tabLantern.ts` — A tab's Lantern state, CLI and lamp label (`useTabLantern`), shared by the tab, Quay and Beam lamps.
- `src/components/lantern/TabLamp.tsx` + `ProjectLamp.tsx` — The lamp on a tab (with the bloom) and on a project pill. `null` in Classic.
- `src/components/lantern/LanternQuay.tsx` — The Quay band under the header: decision cards, count chip, "from …" chip, and the full rail on click.
- `src/components/lantern/useSurfacing.ts` — The FLIP from a tab's lamp into a new Quay card, plus the card fade.
- `src/components/lantern/LanternBloom.tsx` — `useLanternBloom`: the four petals or the calm/keyboard menu on a lamp.
- `src/components/lantern/beamAsk.ts` — The Beam's `?`: open the assistant and send to its chat.
- `src/components/lantern/LanternTide.tsx` — The Tide strip along the bottom edge.
- `src/components/lantern/LanternThreads.tsx` — The SVG overlay of lines between lamps of agents that messaged or handed off.
- `src/components/lantern/useDocumentVisible.ts` — Whether the window's document is shown.
- `src/stores/lanternHandoffs.ts` — In-memory record of hand-offs made through `CliHandoffDialog`, for Threads.
- `src/styles/lantern-chrome.css` — The desktop chrome's Lantern CSS (B1–B7), the last `@import` of `index.css`.
- Existing rows to amend:
  - `CommandPalette.tsx`: "is the Beam under Lantern".
  - `AlertsMenu.tsx`: exports `openAlertTarget`.
  - `RootRail.tsx`: exports `RootRailPopover`.
  - `CliHandoffDialog.tsx`: records the hand-off for Threads.

### UntestedTag ids
`lantern.lamps`, `lantern.quay`, `lantern.surfacing`, `lantern.bloom`, `lantern.beam`, `lantern.tide`, `lantern.threads`.

### Click-through (Settings → General → Interface: Lantern)
1. **Lamps.** Open two agent tabs and a shell tab. Each shows a round lamp where the status mark was; the shell's is square. A project pill shows the most urgent lamp of its tabs. Switch to Classic: the marks are back and the Quay and Tide are gone.
2. **Quay and Surfacing.** Make an agent ask a question while it is not the shown tab.
   - A card fades into the band under the header, the tab's lamp flies into the card, and the count reads "1 waiting".
   - Answer jumps to the tab.
   - With nothing waiting, the band folds to "Nothing waits on you."
   - Clicking the count opens the full rail.
   - Turn on Calm motion: the next card only fades in.
3. **Bloom.** Hold a tab's lamp for half a second, or right-click it: four petals open (Answer, Open, Stop, Continue in…).
   - On a working agent, Stop interrupts the turn.
   - Under Calm, the same rows open as a menu.
   - On a Quay lamp, Tab to it and press the Menu key: the menu opens.
   - Dragging a tab by its lamp still drags and does not bloom.
4. **Beam.** Press Ctrl+K: a wider palette with scope chips. Click `> Actions`: only actions are listed; type "theme" and Settings appear. Type `?how do I sync` with Tabby on and press Enter: Tabby opens and gets the question.
5. **Tide.** A strip sits at the bottom with "While you were away · N" and "Coming up · N". Click the strip and press ←: the caption names the newest past event. Enter opens it. Escape returns to Now.
6. **Threads.** Have one agent `tabs_send` another in the same project: a line arcs between their lamps and one dot travels once (none under Calm). The receiver's Quay card shows "from <sender>". Continue an agent in another CLI: a dashed line joins the old and new tab.

### Flagged for user
- **Nothing was run live.** All seven ids are tagged untested. WebKitGTK behaviour has not been seen in a real window: the petals' transform entry, the Threads SVG over the tab strip, and the transparent range input.
- **Quay scope** leaves out push requests and markup asks; the count chip opens the full rail for them. Say if those should be cards.
- **Threads** draw only between lamps on screen in the shown project. Hand-offs are forgotten at restart. A "Continue in a new session" hand-off made elsewhere than `CliHandoffDialog` is not recorded.
- **Tide** leaves out all-day calendar events and puts a date-only to-do at 23:59. Queued prompt-chart steps (`chart`) are not fed, because no store exposes their times.
- **Beam `?`** sends to the open assistant chat but does not start a new chat. With no chat yet, it opens the panel and the question is lost.
- **Bloom on tabs** has no keyboard route of its own; the tab's context menu stays the keyboard route there.

## C. Phone

Branch `worktree-agent-a87e89a48f7063023` (based on develop `576b484bd`, Lantern A7).

| Commit | Step |
| --- | --- |
| `dc28ee9cb` | C1 — the skin of every phone screen (`mobile-web/src/lantern.css`) |
| `05fbc5e40` | C2 + C3 + C4 — Home: Quay deck, mooring lamps, Tide pill, the bloom, Surfacing (one commit: the three share `Home.tsx`, `NeedsYou.tsx` and the new components) |
| `d0a768631` | C5 — chat/terminal header lamp (56 px) and the restyled question dock |
| `ccc27a875` | C3 fix — the bloom's Escape reads `defaultPrevented` (steering) |
| (this commit) | C6 — left out and flagged; this hand-off |

### What it does
- **C1** `lantern.css` (after A's anchor map): the phone's scale tokens move under Lantern (`--r-sm/md/lg/sheet` 10/14/20/28, `--fs-caption`/`--fs-micro` up to 13 px, `--fs-title` 22 px); headings take the display weight/tracking; the shared controls every screen draws take the Lantern look directly (tab bar, option sheets, sheet grip, scrim, `.primary`, focus ring, Needs you's groups); the project list becomes moorings (one rounded berth each, not an inset group). No literal colour.
- **C2** `NeedsYou` gets an optional `lantern` prop: the same rows (asking, cut off, unseen finished, alerts) are drawn as `QuayDeck` with the same acts (`open` → the tab, ▶ `holdPrompt("continue")`, alert ✓ `resolveAlert`, alert opener → to-do card / Mail); "Later" sends a card to the back; "Show all N" lays the deck out as a list. The glance bar (Home's one door to Agents) stays. `Home` draws `MooringLamps` (a 32 px lamp per activity tab of the project, asking first) under each list/grid project row, and `TidePill` under the deck. Home takes a new optional `calendar` prop (App passes `openSection("calendar")`) for a meeting on the Tide.
- **C3** `LanternBloom`: a tap on any lamp (mooring, Quay card, chat header) opens the 56 px lamp with petals at 12/3/6/9 — Answer / Open / Stop / Continue — filtered by `bloomActions` to what the phone offers from there. Calm (switch or reduced motion) renders the same rows in the phone's `OptionSheet`.
- **C4** Surfacing inside `QuayDeck` (`useLayoutEffect`, Web Animations, transform/opacity only): when the deck's front card is a tab that was not on the deck the last draw, the card drops in (220 ms) and its lamp flies from the mooring lamp (`[data-ln-tab]`) with `--ease-dock` (420 ms). Calm: a 140 ms fade only. Nothing flies on the first answer.
- **C5** `Terminal.tsx` header: `LampButton`/`LanternLamp` at 56 px after ‹ (`order: 0`), state = live question → asking, live work → working, else the row's snapshot as the composer lamp reads it. Its bloom offers Answer (scrolls `.transcript-screen` into view) and Stop (`stopTurn`, the working row's Stop); with neither, the lamp is a plain `img`. The question dock (`.transcript-screen`, `.question-list`) is restyled in CSS only: asking wash, amber ring, 44 px rows, `(Recommended)` row in the accent (`:has(.question-recommended)`).
- **C6** not built (see Flagged).

### Choices
- **Bloom actions per place** (`components/lantern/bloom.ts`): Home = Open always (an unavailable tab opens its project, Needs you's rule), Answer for a question (opens the tab: the phone answers only in the chat's dock), Continue for a cut-off turn (the existing ▶, not "Continue in…"); Home never offers Stop (the phone stops a turn only inside its chat). Chat = Answer while a question is on screen in Focus, Stop while the turn works and the socket is up; never Open.
- **Deck order** (`quayOrder.ts`): overdue / due-now alerts, then asking and cut-off tabs in `needsYouGroups` order, then unseen finished tabs, then the other (reminder) alerts. Concept §5.4 puts alerts first; the reminder alerts (a meeting in 3 h) would otherwise bury questions.
- **Later** lives for the page's life (a module variable, so Home remounting after a chat keeps it), never in storage; it is pruned whenever it is used.
- **No "Seen" button** on finished cards: marking seen without opening is no phone act today; Later covers dismissing for now.
- **The Tide pill sits inline under the deck**, not pinned above the tab bar as in concept §5.6/§7.1: Home scrolls as a page and the Tabby FAB already owns the bottom-right corner; a fixed pill there would overlap both. Its stops are the past events, a Now stop, the events ahead (`tideStops`); the slider holds an offset from Now so a poll adding an older event does not move the marker. Inputs: activity turns (start while working, end otherwise), each tab's `schedules.upcoming`, and the alerts (meetings, to-dos with a card id). No calendar fetch is added.
- **Lantern detection** is `usePhoneLantern()` (`phoneLantern.ts`): `useSyncExternalStore` over the root's `data-ui`/`data-calm` (MutationObserver) and reduced motion, so a switch in the This device sheet repaints Home at once. `calm` = `phoneLanternCalm()`.
- **Lamp names**: `lantern.phone.lampLabel` "{agent}, {label}, {state}"; the CLI for the monogram is the agent label's first word lower-cased (`Codex CLI` → `codex` → X), a local model `local`, a shell `shell`.
- **44 px targets**: every lamp is drawn inside `LampButton` (≥ 44 × 44, the name on the button, the lamp `aria-hidden`).
- **New text ≥ 13 px** in every new element; Classic-era literal sizes below 13 px inside individual screens' rules are not rewritten (see Flagged).

### Gotchas
- `QuayDeck.tsx` and its pure model must not differ only in case (macOS/Windows CI): the model is `quayOrder.ts`.
- The deck's effect depends on strings derived in render (`signature`, front key/kind/tab) so `react-hooks/exhaustive-deps` stays quiet; reading the deck array inside the effect would add a warning.
- `NeedsYou`'s Classic path is unchanged; the Lantern branch returns before it. Home passes `onTabs`/`onAiOff`/`lantern` only under Lantern (spread), so a Classic render calls nothing new.
- jsdom has no `Element.animate` and lays nothing out: the Surfacing test stubs both (`PhoneLanternSurfacing.test.tsx`); the component guards `animate` and a zero-width rect.
- `lantern.css` is scanned by `LanternLamp.test.tsx`: every selector under `:root[data-ui="lantern"]`, no `#hex`/`rgb(` (comments included), no `@import`.

### Gates and tests
`scripts/gates-job.sh start --base develop` (whole branch, after `ccc27a875`'s fix, before this doc commit): all selected gates PASS — brand, whitespace, lint (no new warnings in the touched files; the one Terminal.tsx warning at the `setUploads` effect predates C), build (tsc, desktop, phone and web bundles), vitest `--changed develop`; no Rust change, so clippy and cargo were skipped.
Full vitest on the branch: **14483 tests, 1364 files, all passing** (develop at `576b484bd`: 14459 / 1360, so +24 tests, +4 files). The first full run caught one failure of mine, `MobileKeydownGuards` (the bloom's Escape listener did not read `defaultPrevented`), fixed in `ccc27a875`.
The phone bundle was not rebuilt (`npm run mobile:bundle`): the running app embeds the old one until it is rebuilt.

New tests (`src/__tests__/lantern/`): `PhoneLanternModel.test.ts` (deck order, Later, prune, Surfacing trigger, bloom mapping both places, Tide inputs/stops/stepping, tab → lamp), `PhoneLanternHome.test.tsx` (Classic renders no `ln-` element and keeps Needs you; Lantern deck + Later + Show all; mooring lamps + bloom → open; Continue holds "continue"; calm bloom is the option sheet; Tide scrub + jump + back to now; switching back to Classic live), `PhoneLanternSurfacing.test.tsx` (flight frames, calm fade, nothing on the first answer), `PhoneLanternChatHeader.test.tsx` (Classic none, Lantern 56 px asking lamp). Not run live.

### Filemap rows to apply (`docs/filemap_frontend.md`)
- New row: `| mobile-web/src/components/lantern/` (`QuayDeck.tsx`, `quayOrder.ts`, `MooringLamps.tsx`, `TidePill.tsx`, `tidePhone.ts`, `LanternBloom.tsx`, `bloom.ts`, `LampButton.tsx`, `phoneLantern.ts`) | The phone's Lantern chrome (plan step C): `usePhoneLantern()` follows the root's `data-ui`; Quay deck over Needs you's rows (order + Later in `quayOrder.ts`, Surfacing in the deck's layout effect), mooring lamps, the Tide pill (stops from activity + alerts, `tidePhone.ts`), the bloom (petals per place in `bloom.ts`, calm = OptionSheet), 44 px `LampButton`; all render only under Lantern |`
- Row 29 (`uiStyle.ts` + … + `lantern.css`): append "; `lantern.css` also skins every screen (scale tokens, tab bar, sheets, moorings) and styles the Lantern chrome (`components/lantern/`), chat lamp and question dock".
- Row 73 (`screens/Home.tsx`): append "; under Lantern: mooring lamps, the Tide pill, the lamp bloom (`components/lantern/`), `calendar` prop for the Tide's meetings".
- Row 86 (`NeedsYou.tsx` …): append "; `lantern` prop draws the same rows and acts as the Quay deck (`components/lantern/QuayDeck.tsx`)".
- `screens/Terminal.tsx` row (if one exists): "under Lantern the header carries the 56 px tab lamp and its bloom (Answer / Stop)".

### UntestedTag ids (`src/lib/untested.ts`, `// lantern.phone` block)
`lantern.phone.quay` (also covers Surfacing), `lantern.phone.moorings`, `lantern.phone.tide`, `lantern.phone.bloom`, `lantern.phone.chatHeader`.

### Click-through on the phone (never run live by an agent)
1. Phone → ⚙ This device → Interface: **Lantern** (or Same as desktop with the desktop on Lantern). Home repaints at once: rounded moorings, Lantern colours, headings heavier.
2. With an agent asking on the desktop: Home shows "N waiting" and the front card (amber ring, the lamp with the flame, "Waiting for your answer"). **Answer** opens the chat; the question dock there has an amber ring, 44 px options, the recommended one in the accent.
3. With two or more cards: **Later** sends the front card to the back; **Show all N** lists them; **Show as a deck** folds back. An alert's ✓ resolves it as in Classic; a cut-off tab's ▶ Continue sends "continue".
4. Each project row shows a lamp per working / asking / cut-off / done agent tab, its label under it. Tap one → the bloom (Answer at top for a question, Open at right, Continue at left for a cut-off turn). Tap outside or Back closes it.
5. Start a new question on the desktop while Home is open (Full motion): within one poll the card drops in and its lamp flies from the mooring into it. With Calm motion on: the card only fades in, and a lamp tap opens a plain sheet with the same rows.
6. Tap the Tide pill ("Now 14:32 · Next …"): drag the slider through past turns and what is ahead; the caption names each; **Go there** opens the tab / Calendar / the to-do card; **Back to now** returns.
7. Open an agent chat: the header shows the 56 px lamp (asking while a question is on screen, turning while it works). Tap it while it works → Stop; while asking → Answer scrolls to the dock.
8. This device → Interface: **Classic** → everything looks exactly as before (no deck, no lamps, no Tide).

### Flagged for user
- **C6 Threads: left out.** The phone API carries no tab-messaging or hand-off data (`services::mobile_control` has no such route; nothing records hand-offs), and adding it would be a new backend surface; Fixed decision 9 says leave it out of v1.
- **"Continue in…" (hand off to another CLI) is no phone act today**, so the bloom's Continue petal is the cut-off turn's ▶ Continue only. A real "Continue in…" on the phone needs a new API route.
- **Stop from Home**: the phone stops a turn only inside its chat (the websocket's Esc); Home's bloom has no Stop. A Home Stop would need a new API route.
- **Answering on the deck**: the activity list carries no question text or options, so a Quay card cannot answer inline (concept §7.1's option chips); "Answer" opens the chat's dock. Inline answers need the question in `/activity` (new backend surface).
- **The Tide pill is inline under the deck**, not pinned above the tab bar (see Choices); the concept's thumb bar (Harbour · Quay · Beam · Tide · Inbox) and the Beam on the phone are not in step C and were not built.
- **13 px floor**: new Lantern elements and the shared scale tokens honour it, but many Classic-era rules in `style.css` set literal sizes below 13 px (e.g. `.72rem`); C1 does not rewrite them (a root font-size bump would resize every rem-based spacing). Decide whether a per-screen pass is wanted.
- Still open from A: phone fonts not bundled; `theme-color`/splash follow the Classic page colour (`pageColors.ts` untouched by C).

## Final review

Range `c3bbc272a..f5ce6e399` (A, C, B and the filemap rows), read as code against the plan's Fixed decisions and AGENTS.md. Not run live.

### Checked and found sound
- **Classic is untouched.**
  - Every Lantern component returns `null` in Classic. Every rule of the four desktop sheets and the phone's `lantern.css` sits under `:root[data-ui="lantern"]`.
  - TabBar, DetachedCenterPanel, ProjectPill and AppShell change only through a `useUiStyle()` branch or a null-rendering mount. On the phone, NeedsYou, Home and Terminal take their Lantern branch only under `usePhoneLantern().lantern`.
- **CommandPalette in Classic** matches `c3bbc272a`. `parseBeam` with `lantern: false` offers only `#` and `@`, tests them in the old order, and slices and trims the same way. The class, placeholder and status marks are unchanged.
- **`AlertsMenu`'s extracted `openAlertTarget`** runs the same steps in the same order.
- **Invariants:**
  - no bare `listen()`;
  - no `.split("/").pop()`;
  - no external links;
  - no `any`;
  - no hardcoded display text;
  - shadows are static, and only transform and opacity animate;
  - every entry or loop stops under calm, the CPU paint path, Energy Saver and reduced motion;
  - the bloom's menu form uses the shared `ContextMenuPortal` and `.tab-new-menu`;
  - the phone API gains only `/status`'s `ui_style` (no ids or paths);
  - the untested register and the source agree (all 15 `lantern.*` ids).

### Fixed
- **The phone's lamp monogram did not match the desktop's** (`mobile-web/src/components/lantern/phoneLantern.ts` `tabCli`).
  - Cause: `agent_label` is the registry's display name, and the phone read its first word. "Google Antigravity" became `google`, which wears **G**, while the desktop lamp wears **A**. "Mistral" became M where the desktop wears V (`vibe`).
  - Fix: `tabCli` now maps the label back to the registry id through `AGENT_CLI_ROWS`, the same table the desktop's `lanternCliOfTab` reads.
  - Test: `PhoneLanternModel.test.ts`, "wears the desktop lamp's monogram for every registry CLI".
- **Dead code:** `lanternPaint` and `LANTERN_DAY_THEMES` (step A) had no caller. The Day selector in `lantern-tokens.css` is the only list, so both are removed, along with their test. Section A's contract list above still names them; they are gone.
- **Docs:**
  - `docs/context/lantern_ui.md` now names B's and C's hook-in points.
  - Filemap rows: the `lib/lantern/` row no longer names `lanternPaint`; `useDocumentVisible` says what it holds; `CliHandoffDialog` records hand-offs.

### Flagged for user
- **The Quay count says "0 waiting" beside finished cards.** `quayCount` counts finished turns as not waiting, so a band holding only unseen finished turns reads "0 waiting". An interrupted turn counts as an *alert* ("1 waiting · 1 alert"). Its card text, "You stopped this turn", is wrong when a limit cut the turn off.
- **The Tide's range input places events by index, the dots by time.** The transparent range spans the track with one step per event, while each dot sits at its time. A click on a dot can pick a neighbouring event; keyboard stepping is unaffected.
- **The phone Home bloom can repeat a Continue.** Home's bloom offers ▶ Continue on a cut-off tab without knowing Needs you's `continued` set. Between a sent Continue and the next poll, the bloom offers it again; the deck card does not.
- **Two bloom and scrub models.** The desktop (`lib/lantern/bloom.ts`, `tideScrub.ts`) and the phone (`components/lantern/bloom.ts`, `tidePhone.ts`) each define `BLOOM_ORDER`, a `bloomActions` and a `tideStep`, with different shapes:
  - The desktop draws all four petals, with the unusable ones dimmed; the phone draws only the petals it offers.
  - The desktop treats Now as `null`; the phone makes Now a stop.

  They behave consistently today. Decide whether one shape should be shared.
- **`BEAM_PREFIX` repeats** `paletteEvent`'s `FILE_FILTER`/`TAB_FILTER` literals (`#`, `@`).
- **Under Lantern, a popout's palette** hides the scope chips, but a typed `>` or `?` still drops its first character from the tab search. Classic already does this with `#`.
- **Calm is the Linux default.** `useLanternCalm` counts the CPU paint path, so on Linux the bloom opens as a menu and nothing flies unless the GPU path is on. That is the contract's calm rule (`useLanternCalm`), but the user may expect petals.
