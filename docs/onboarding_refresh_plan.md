# Onboarding refresh plan (2026-12-09)

Bring the user-facing learning surfaces up to date with features landed since
they were last refreshed, and make the refresh a recurring routine.

## Surfaces and their last content refresh

| Surface | Files | Last refreshed |
|---|---|---|
| Desktop feature hints | `src/lib/shortcuts/featureHints.ts` (`FEATURE_HINTS`), `hints.ts`; text `hint.f.<id>.*` in all five `src/lib/i18n/*.ts` | 2026-11-04 (`ce1c58fa2`) |
| Phone tips | `mobile-web/src/screens/Terminal.tsx` (`CHAT_TIPS`/`TABBY_TIPS`), `Mail.tsx`, to-do/calendar `*_TIPS`, project-screen `HintQueue` | 2026-11-15 |
| Lessons | `src/lib/lessons.ts` (`LESSONS`), `src/lib/tour.ts`; intro goals `src/components/layout/intro/introData.ts` | 2026-11-09 |
| Feature Guide | `HELP_SECTIONS` in `src/components/layout/SettingsPanel.tsx`; `help.<section>.item<N>.*` keys | check `git log -S` |
| Menu search | Settings search `SEARCH_INDEX` in `src/components/layout/settingsIndex.ts` (also feeds Ctrl+K); `CommandPalette.tsx` actions | 2026-12-07 (rolling) |
| Intro wizard | goal → lesson map `INTRO_GOAL_DEFS` in `src/components/layout/intro/introData.ts`, For you page | with lessons |
| Header search + Ctrl+K | `CommandPalette.tsx` actions, header search sources | rolling |
| Shipped feature list | `docs/guide/features.md` (README links it) | 2026-11-22 |
| Help (help MCP + Ask) | `docs/help/*.md` (compiled in by `build.rs`), `docs/help/settings-links.md` is generated | rolling |

## Fixed decisions

- Baseline for "new": commits after **2026-11-04** (`ce1c58fa2`) through
  `249a47e93`. For the rolling surfaces (search, help) a feature counts only
  if it is not covered yet — check, don't assume.
- Only **user-visible, landed** features. Skip refactors, fixes, perf, CI,
  backend-only plumbing, internal tooling. Features with an `UntestedTag` row
  may get a hint/help entry; say nothing that promises more than the code does.
- No surface invents behaviour: every claim is checked against the code.
- Hints anchor only to controls outside dialogs (hints sit below modals) and
  to selectors that exist in source (`FeatureHints.test.ts` enforces it).
- Lesson steps spotlight only persistent entry-point controls; in-menu steps
  are centered cards (`anchor: null`); a `StepTask` only on always-present
  controls.
- All text via i18n, **all five dictionaries** (en, de, es, fr, it) for every
  new key; no hardcoded display text; brand via `{app}`.
- Never spell the app name in code (`scripts/brand-check.sh`).
- Help docs: edit the topic file that owns the area; never hand-edit the
  generated `settings-links.md` — after a `settingsLinkTargets` change,
  regenerate it with `UPDATE_SETTINGS_LINKS=1 npx vitest run src/__tests__/shell/SettingsLinkCatalog.test.ts`.
- `docs/help/` is compiled into the binary: it reaches the help lane and
  Tabby only after a build (say so in the report).
- Implementers work in the shared tree (no worktrees, no commits); edits are
  additive. On "file modified since read", re-read and retry. Other sessions
  edit this tree: touch only your own lines.

## Steps

1. **Inventory** (3 parallel, read-only): one per date slice, each writes
   `tmp/onboarding_refresh/inventory_<n>.md`: per feature — name, commit(s),
   desktop/phone, where it lives in the UI (component + a stable selector
   class if any), one-line what the user does with it, and which surfaces
   already cover it (hint / phone tip / lesson / guide / search / help).
2. **Consolidate** (main): merge into `tmp/onboarding_refresh/inventory.md`
   with a per-surface worklist.
3. **Implement** (4 parallel):
   - A — lessons (+ intro goal mapping where a goal now has a better lesson).
   - B — desktop feature hints + phone tips.
   - C — Feature Guide + menu search (settings search index, Ctrl+K actions).
   - D — help docs `docs/help/*.md` + `docs/guide/features.md`.
4. **Final review** (1): checks every new key in five dictionaries, selectors
   exist, no false claims against the code, brand/i18n rules; fixes confirmed
   bugs only.
5. **Routine** (main): skill + AGENTS.md pointer + marker of the last covered
   commit, so the refresh repeats.
6. **Gates** (main): `scripts/gates.sh` once after the last edit.

## Organisation

Inventory: 3 Sonnet (disjoint commit slices, 226 rows in
`tmp/onboarding_refresh/inventory_{1,2,3}.md`). The range proved large, so the
user allowed two more Opus: implementers split per surface, each reading all
three inventories (no main-agent consolidation):

| Agent | Model | Surface |
|---|---|---|
| A | Opus | Lessons + intro goal map |
| B | Opus | Desktop feature hints |
| C | Opus | Phone tips |
| D | Opus | Feature Guide + `docs/guide/features.md` |
| E | Opus | Settings search, settings links, Ctrl+K / header search |
| F | Sonnet | `docs/help/*.md` (incl. stale text) |
| R | Sonnet | Final review |

At most five run at once; F starts when the first of A–E finishes. Shared
files: the five i18n dictionaries (each agent adds keys under its own
prefix). Each agent writes `tmp/onboarding_refresh/handoff_<X>.md`: what it
added, what it skipped and why, open doubts. No agent runs the full gates;
targeted vitest files only. Main runs `scripts/gates.sh` once at the end.

## Status (2026-12-09)

Done, uncommitted, never live. Gates: all pass except one `test-dlib` flake (`sysstat` relaxed lookup; passes alone, file untouched). Per-surface results: `tmp/onboarding_refresh/handoff_*.md`, review: `review.md`. Covered-through marker set to `249a47e93` in `docs/context/onboarding_refresh.md`.
