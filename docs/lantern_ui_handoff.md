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
