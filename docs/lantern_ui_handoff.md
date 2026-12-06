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
