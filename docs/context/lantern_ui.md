# Lantern — the alternative interface

Lantern sits beside Classic behind one setting. It **reskins** the existing
app through tokens and mounts its own chrome (lamps, Quay, Tide, Beam,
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
default. `stores/settings.applyUiStyle` puts `data-ui="lantern"` and, with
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
(`lib/lantern` `LANTERN_DAY_THEMES`, `lanternPaint`). Lantern components read
`--ln-*` directly.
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
- `tideEvents(inputs, now, window?)` → time-ordered `TideEvent[]` with a
  `target` (`tab` / `schedule` / `calendar` / `todo`). Inputs: turns,
  milestones, `comingUp` (`ComingUpItem` fits), calendar events, to-dos.
  `tideNowIndex` finds Now. Lists and jumps only; no re-lighting.
- `threadPairs(messages, handoffs, now, window?)` → undirected pairs (`TabMessage`
  fits; messages ≤ 10 min, hand-offs any age, `fresh` for the one dot).
  Nothing records hand-offs yet: the surface that runs one keeps it.

**The lamp** `src/components/lantern/LanternLamp.tsx` + `src/styles/lantern-lamp.css`:
`<LanternLamp look={lanternLook(state, cli)} size={20|32|56} label={t(…)} />`;
a `span role="img"` unless it has `onClick` or `as="button"`; `still` holds
its loops; forwards a ref (flights measure it); `--ln-lamp-bg` is the surface
the marks are outlined against. Same component on both builds.

## Where B (desktop) and C (phone) hook in

- Strings: append inside `// lantern.desktop` … `// lantern.desktop end` (B)
  or `// lantern.phone` … `// lantern.phone end` (C) at the end of every
  `src/lib/i18n/*.ts` (the phone uses the same dictionaries).
- Untested rows: the same two blocks at the end of `src/lib/untested.ts`, ids
  under `lantern.`.
- Desktop chrome extends the existing components (TabBar, project strip,
  CommandPalette, AppShell mount points) behind `useUiStyle()`; no second shell.
- Phone screens read `readPhoneUiStyle`/`resolvePhoneUiStyle`
  (`mobile-web/src/uiStyle.ts`) or the root's `data-ui`; calm is
  `phoneLanternCalm()`.
- Data comes from what exists (Fixed decision 9); the phone API carries no
  raw ids or paths — a feature that would need them is flagged, not added.
