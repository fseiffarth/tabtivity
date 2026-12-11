# Onboarding refresh

The surfaces that teach Tabtivity to its user drift behind the code: features
land daily, but hints, lessons and the Feature Guide were written once. This
doc names every surface, records how far the last sweep reached, and gives the
sweep's steps. The Claude skill `refresh-onboarding` runs it.

## Covered through

<!-- The sweep updates this line last, after its gates pass. -->
**`249a47e93`** (2026-12-09). Commits after it are not yet swept.

Due when `git rev-list --count 249a47e93..HEAD` passes ~600 (about two
weeks of work), or the user asks. Replace the sha in both places when you
move it.

## Two layers

- **Per feature (every agent, in the feature's own change):** a new
  user-visible feature gets its `docs/help/` paragraph, and a setting gets its
  `SEARCH_INDEX` row. That is the `AGENTS.md` rule; it keeps search and help
  current between sweeps.
- **Sweep (periodic):** everything that needs judgement across many features
  at once — which ones earn a hint, a phone tip, a lesson step or a Feature
  Guide row, and keeping those surfaces small. A hint per feature would bury
  the good ones.

## Surfaces

| Surface | Where | Rules |
|---|---|---|
| Desktop feature hints | `src/lib/shortcuts/featureHints.ts` (`FEATURE_HINTS`), situational ones in `hints.ts`; text `hint.f.<id>.title/body` | Anchor outside dialogs (hints sit below modals; the console window is the exception: a target inside it shows while it is the only layer open); the selector's class must appear in source (`FeatureHints.test.ts`). Prefer always-on chrome (`ambient`). |
| Phone tips | `*_TIPS` arrays (`rg -n "_TIPS" mobile-web/src`): chat, Tabby, project screen, to-do, mail, calendar | One idea per tip, about the screen it sits on. |
| Lessons | `src/lib/lessons.ts` (`LESSONS`, tiers easy → hard), `src/lib/tour.ts` | Spotlight only persistent entry-point controls; in-menu steps are centered cards (`anchor: null`); a `StepTask` only on a control that is always there. |
| Intro wizard | `src/components/layout/intro/introData.ts` (`INTRO_GOAL_DEFS`: goal → lessons) | A new lesson joins the goal it serves. |
| Feature Guide | `HELP_SECTIONS` in `src/components/layout/SettingsPanel.tsx`; `help.<section>.item<N>.term/desc` | One row per capability, not per button. |
| Settings search / Ctrl+K | `SEARCH_INDEX` + `settingsLinkTargets` in `src/components/layout/settingsIndex.ts`; actions in `CommandPalette.tsx` | After a `settingsLinkTargets` change: `UPDATE_SETTINGS_LINKS=1 npx vitest run src/__tests__/shell/SettingsLinkCatalog.test.ts` regenerates `docs/help/settings-links.md`. |
| Help (help lane, Tabby, header ?) | `docs/help/*.md`, one topic per area | Compiled into the binary by `build.rs`: an edit reaches agents only after a build. |
| Shipped feature list | `docs/guide/features.md` | Plain-language, one line per feature. |

Every surface: text through i18n in all five dictionaries (`en de es fr it`),
the brand through `{app}`, claims checked against the code. A feature behind
an `UntestedTag` may be taught; describe only what the code does.

## Sweep steps

1. **Inventory** commits `<covered>..HEAD`: one row per user-visible feature
   (skip fixes, refactors, perf, CI, plumbing) with where it lives, a stable
   selector, and which surfaces already cover it. Split a long range by
   commit count across read-only agents; write rows to
   `tmp/onboarding_refresh/`.
2. **Worklist** per surface: the uncovered features worth each surface (a
   hint/lesson only for frequent, non-obvious features reachable from a
   persistent control; help and search for everything).
3. **Implement** per surface. The i18n dictionaries are shared: add keys under
   the surface's own prefix.
4. **Review**: every new key in five dictionaries, every selector present in
   source, every claim true in code.
5. **Gates** (`scripts/gates.sh`), then move **Covered through** to the swept
   head.

The 2026-12-09 sweep's plan: `docs/onboarding_refresh_plan.md`.
