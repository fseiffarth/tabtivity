# Side panel redesign, round 2 — handoff

Plan: `docs/side_panel_redesign_plan.md`. Each implementer fills its own section
only: commit shas, choices it made where the plan left room, gotchas, gate status
with test counts, filemap rows to change, and "Flagged for user".

## Kit (main agent)

`SidePanelViewTitle` + `SidePanelDockContext`, `.sp-view-title` CSS, test.

## A — frame

Branch `worktree-agent-a0ead1cd0d978c3b6`; commit `bb2dfd06f` (the whole step; a
second commit holds this section).

**Done (plan A.1–A.7)**
- `ProjectFilesView` is now a thin wrapper that provides `SidePanelDockContext`
  (`!!railViewSwitcher`) around `ProjectFilesViewBody` (the old component, renamed:
  no re-indent, so B's and C's regions merge cleanly). The `.side-dock-view` block
  and the `lantern.sidePanel` pill (row removed from `untested.ts`) are gone.
- Header: `.side-panel-header` is a column. Line 1 `.side-panel-head-line`: pin,
  `.side-panel-mark` (24 px, first letter, `--mark-color` from the project's
  category colour, else accent), `.side-panel-name` (hover card and right-click pill
  menu kept), `ProjectMenu`. Line 2 `.side-panel-status`: `headerTags` as words
  joined by `·` (same click / context menu / tooltip; SSH word keeps the right-click
  Remote machines menu). Box and root scopes keep today's name (hexagon / ✦ Root) and
  get no mark and no ⋯.
- `files/ProjectMenu.tsx`: ⋯ button + `ContextMenuPortal` (`keepBelow`). Rows per
  scope as planned; Phone access… calls `onOpen(anchor)`, and `ProjectFilesView` opens
  its still-mounted `MobileAccessPicker` at that point. Footer = `version` prop
  (`ProjectFilesView` `version`, passed by `SidePanel` as `v<ver> · <commit>`).
- `files/ConnectionStrip.tsx`: lamp + word, `FileSourceSwitch` (a host-pinned project
  shows its existing `sidePanelViews.pinned` pill instead), `RunHostPicker strip`
  (Remote side only), Connect button while off/error/unknown. Connect =
  `useConnectDialogStore.open(projectId, "primary")`, the Remote machines window's own
  Connect…, so it is a click and may prompt. The compact viewer gets the same strip
  (not on a pinned project, as before), Connect included.
- `SidePanel.tsx`: hidden subwindows are a bar at the foot (`.hidden-subwindows`,
  collapsed until clicked, rows list above the bar line, icons from `Icon.tsx`).
  Footer: DEV only, TTY rate + RSS + DEBUG, no version; release renders none.
  `ProjectFilesView` places `{hidden}{footer}` through `frameFooter` (Files view) and
  after the git block (other views).
- Files `+` menu: Import files…, Import folder…, Open in file manager, Recent
  downloads (check row), each only where its old button showed; `toolbarActions` is
  now `filesActions` in the dock too.
- CSS: `files-panel.css` (head, mark, name, status, `.project-menu-*`, `.conn-strip`,
  `.hidden-subwindows` bar), `side-dock.css` (head rules only; the rail rules are
  untouched), `lantern-chrome.css` side-panel head block. 24 + 24 + 8 + ~16 px = well
  under 76 px for the two lines on a local project.
- Tests: new `ProjectMenu`, `ConnectionStrip`, `SidePanelHead`; updated
  `SidePanelActivityRenders` (collapsed by default, opens, dot while shut),
  `HostPinnedFilePanel` (two Connect buttons: tree prompt and strip),
  `SidePanelHideOthers` (menu flow), `SidePanelViewMemory` (no heading row; actions in
  the tree's toolbar row). `IdeHeaderButton` and its test are deleted.

**Choices where the plan left room**
- "Hide other projects" is a `role="menuitemcheckbox"` row; its label is constant,
  the tick shows the state (the old "Show other projects" label is not used).
- ⋯ menu label row = the project's name plus the `sidePanel.projectMenu` pill.
- `RunHostPicker` got a `strip` prop (▶ + machine name + ▾; the "Run: <machine>"
  sentence stays the tooltip). No other caller changes.
- `.files-actions-row` (a box, or a disconnected remote source, where no tree draws
  the toolbar row) now starts with `SidePanelViewTitle view="files"` in the dock
  (`ProjectFilesPane.tsx`, a three-line edit outside A's file list: nobody owned it).
- Hidden bar singular/plural: two keys, `sidePanel.hiddenWindowsOne` / `hiddenWindows`.
- Removed as dead: `IdeHeaderButton` (+ `projectFilesView.openInIde` row), dead i18n
  keys `sidePanel.hiddenCount`, `projectFilesView.{logout,logoutAriaLabel,
  mobileAccessAria,importTitle,openInIdeAria,openInIdeMenuTitle,openInIdeGroup}`,
  `.side-panel-type-tags` (projects-tabs.css) and the solo/ide/mobile button rules.
  `settingsButton` (the gear) stays, used only by the compact viewer's view strip
  (B's block still reads it).

**Gotchas for the merge**
- In `ProjectFilesView.tsx` A touched, outside its header region: the import list,
  two lines near `viewCount` (`currentView`, `currentCount` deleted), the props
  (`version`), and three one-line edits at the bottom (`frameFooter={<>{hidden}{footer}</>}`,
  `toolbarActions={filesActions}`, `{view !== "files" && <>{hidden}{footer}</>}`).
- Steering: `.side-dock-view-title` now only exists where a view renders
  `SidePanelViewTitle` (Files: B's breadcrumb root, or the box/disconnected row
  above). Until B and C land, the other views have no title in the dock.
- `file-tree.css` (B's file) holds now-dead rules: `.side-panel-conn-logout`,
  `.side-panel-source--compact` (+ its `.side-panel-run-host` rule). Left alone to avoid
  a conflict; B or the merge can delete them. `.side-panel-source` itself is still
  used by `ProjectFilesPane`'s sync row.
- Feature hint `hidden-subwindows` (anchor `.hidden-subwindows`, kept) still reads
  "One row per hidden subwindow. Click a row…": for the next onboarding sweep ("click
  the bar to list them, then a row to restore it").

**Gates** (run from the worktree, base `40f09a6a6`): brand-check PASS, `git diff --check`
PASS, `npm run lint` PASS (0 errors; only the two old exhaustive-deps warnings in
`ProjectFilesView`), `npm run build` PASS, `cargo clippy -p tabtivity -p app-serverd`
PASS. The other Rust gates (clippy-dlib, clippy-dmn, cargo tests) were still queued when
this was written: nothing in Rust changed. `gates.sh`'s own vitest step ran no tests
(`--changed` against an already-committed HEAD), so vitest was run by hand with
`npx vitest run --changed 40f09a6a6`: 1125 files, 11526 tests, 11512 passed; the 14
failures were 9 in `MobileProjectAccess` (fixed afterwards, 9/9 pass) and 5 not from this
step (below). Earlier whole-directory runs of shell/files/projects/tabs/theme/editor:
3239 tests, only the pre-existing ones failing.

**Pre-existing failures on `develop` (not A's):** `TypeScale` (`font-size: 26px` in
`stats-deck.css`), `UntestedRegistry` (`deckSpeakerApp.window` has no pill), `i18n`
(`deckSpeakerApp.noEditor`, `deckPresenter.swapScreens*`, `deckPresenter.helpSwap*`
missing in de/es/fr/it), `DeckAudienceUnmount` and `DeckPresentingSleepHold` (cannot find
the "Present fullscreen" button): all the deck work, not this step.

**Filemap rows to change (`docs/filemap_frontend.md`)**
- Add `files/ProjectMenu.tsx`: the side panel header's ⋯ menu (IDE rows, Phone
  access…, Hide other projects check row, Remote machines…, Disconnect, Project
  settings…, version footer); its popovers stay mounted by `ProjectFilesView`.
- Add `files/ConnectionStrip.tsx`: a remote project's one connection row under the head
  (state word, source switch, run-host picker, Connect = `useConnectDialogStore`).
- `layout/SidePanel.tsx` (line ~194): hidden-subwindows bar at the foot (collapsed
  by default), DEV-only footer meters, passes `version` for the ⋯ menu.
- `files/ProjectFilesView.tsx` (line ~420): last sentence ("The Classic dock alone
  uses a titled view with Files actions…") becomes: the dock's views title
  themselves (`SidePanelViewTitle`, `SidePanelDockContext`); the header is two lines
  with a ⋯ menu; the Files `+` menu.
- `projects/IdeMenuItems.tsx` (line ~216): drop `IdeHeaderButton` from the row.
- `styles/side-dock.css` (line ~131): drop "heading" wording, now rail + dock head only.

**Flagged for user**
- Never run live. The strip's Connect, the phone picker opening at the ⋯ menu's
  position, and the bar opening upward are the parts worth a click.
- Behaviour change: with exactly one detected IDE the header used to launch it on
  one click; it is now ⋯ → Open in <IDE> (two clicks).
- The ⋯ menu's version line replaces the footer row in release builds; the footer
  (and `.app-version-label` / `.app-version-commit` CSS in the frozen `shell.css`) is
  now unused: delete those two rules whenever `shell.css` is free.

## B — rail, strip, counts, Files title row, four views

Branch `worktree-agent-ab51865dac485a53e`, commit `6078d96f0` (+ the handoff commit after it).

**Done (plan step B, all ten points).**
- `sidePanelViews.ts`: `group` and the new order (files, git, remarks, todo, orange | agents, windows, sessions, jobs | clis, archive). Steering needed no change: it walks the Nth available view; slot keys 1-9 follow the order (Jobs is 9th, CLIs/Archive have none).
- Badge rule in one place, `files/SidePanelViewBadge.tsx` (`sidePanelBadgeOf`, `withBadgeWord`, `SidePanelViewBadge`); used by the rail (`AppShell.tsx`) and the strip (`ProjectFilesView.tsx`). Count chip `.sp-view-badge` and rail group gap `.srr-gap` (hairline `role="separator"`) are in `side-dock.css` (rail rules) with a Lantern hairline in `lantern-chrome.css`; the strip gap `.sp-strip-gap` is in `files-panel.css`.
- `stores/sidePanelCounts.ts` (`byScope`, `setCounts`, `useSidePanelCounts`). `ProjectFilesView` writes it in one effect next to `viewCount`; a field not yet known is `undefined` and the store keeps the last value. Diverged is known only for a remote project with a sync map; Sessions only while active with a store reading; Jobs only after a queue poll returned (new `jobsKnown` state set in `pollJobs`).
- Agents dot: `useActivityStore(s => s.attentionByScope[scope] === "decision")`, amber `var(--warning)`; same in the strip.
- Files title row: new `FileTree` prop `rootTitle` (ProjectFilesPane passes `docked` from `SidePanelDockContext`, so no change in ProjectFilesView). The root crumb is a button inside `SidePanelViewTitle view="files"`. The folder total and the narrow sort dropdown left the toolbar: the `.file-cols` header is now always drawn (narrow: Name + Size + the active sort column + the total; wide: unchanged grid, the total shares the Share track). A host without `onSortChange` (compact viewer) keeps the total in the toolbar. Box / remote-blocked `files-actions-row` also starts with the title when docked.
- Remarks, To-do, CLIs, Archive per plan points 6-9 (see tests). CLIs: `CliOverviewBody` gets `panelTitle` (the Agents Usage section keeps its own heading). Archive: `TabArchiveList` gets `titled` (default true; the + menu dialog passes false and keeps its always-open filter and text Delete button); groups Today / This week (last 7 days) / Older.
- Untested pill `sidePanel.railBadges` + register row. It sits in the rail's right-click menu (a disabled hint row, key `appShell.railBadgesHint`) since the rail buttons are too small for a pill.

**Choices where the plan left room.**
- Title tooltips carry the badge word: "Show the Git panel (changes to commit)". The existing rail test that looked up the exact Git title now matches `/^Show the Git panel/`.
- Older starts folded unless it is the only non-empty group or a filter is typed.
- `--bg-panel-raised` does not exist: the CLI card uses `--bg-subtle`.
- Strip Archive title keeps its count (tooltip only); the visible Archive badge is gone.
- Removed the narrow sort dropdown and its CSS (`.file-tree-sort*`).

**Gotchas.**
- Narrow header shows only Name, Size and the currently active sort column, as the plan says, so Type / Created / Modified / Git sorting cannot be picked in the narrow layout any more (Type and Created were never in the wide header either). Flagged below.
- The count chip and the steering key cap share the rail button's top-right corner; the cap is z-indexed above the chip while steering.
- Until A lands its `SidePanelDockContext` provider, the dock still shows A's old `.side-dock-view` heading above my title row (and `rootTitle` stays off, since the context is false).
- `src/__tests__/shell/i18n.test.ts` fails on develop independent of this work (5 deck keys missing in de/es/fr/it: `deckSpeakerApp.noEditor`, `deckPresenter.swap*`, `help Swap*`).
- `ProjectFilesPane.tsx` and `viewers.css` / `projects-tabs.css` / `side-panel-kit.css` (`.sp-bar--progress`) were touched beyond the listed files, minimally.

**Gates: skipped on the user's word.** Before that word arrived a partial run showed lint PASS, `npm run build` PASS, brand-check PASS, whitespace PASS; the vitest gate (`--changed`, whole suite because `en.ts` changed) timed out at 1800 s under load, no failure named. After the word: touched and added test files only, 11 files, 116 tests, all passed (SidePanelEdgeRail 35 incl. 4 new rail tests, SteeringSidePanel, FileTreeRootTitle 3 new, SidePanelBadges 9 new, SidePanelViews 6, DevTodoView, RemarksPane, FileTreeDirSize, FileTreeRowGrid, TabArchiveList 6, CliOverviewView 6).

**Filemap rows to change (`docs/filemap_frontend.md`).**
- `files/sidePanelViews.ts`: add "`group` (project/running/app) and the rail/strip order".
- New: `files/SidePanelViewBadge.tsx` (the one badge rule for rail and strip), `stores/sidePanelCounts.ts` (per-scope diverged/sessions/jobs the panel writes, the rail reads).
- `files/FileTree.tsx`: "`rootTitle` root crumb; column header carries folder total and sort".
- `tabs/TabArchiveList.tsx`: day groups, `titled`.

**Flagged for user.**
- Narrow-layout sort loses Modified/Git/Type/Created choice (see gotchas); say if the narrow header should keep Modified.
- Rail pill is in the right-click menu, not on a button.
- Not live-verified: the rail separators, chip position, Lantern hairline, container-query narrow header.


## C — Git, Diverged, Sessions, Jobs, Apps, Agents

Branch `worktree-agent-ab06344db64a59457`; code commit `2183600e4`.

**What changed**
- Git: `GitHistory` toolbar is now the title row (`SidePanelViewTitle view="git"` with the `gitPendingColor` dot via new prop `titleFlag`, branch chip, `.git-history-count` ↑n ↓n, worktree, Fetch, Refresh). Prop `upstream` changed from a string to `{ destination, ahead, behind }` (the old sentence is its `title`). New props `titleFlag`, `cleanNote`. Footer: `git-step-dot` spans gone; `data-testid` `add-bar`/`commit-bar`/`push-bar` moved onto the buttons; one `settings-btn sm primary`, the rest `btn-quiet`. Commit textarea sits in a `.git-commit-card` with a "Commit message" label. Clean-state line `.git-clean-note` is computed in `ProjectFilesView` (`gitCleanNote`), only with a known status and a named upstream.
- History rows: two lines (subject + refs, then hash · author · "not pushed"), `GRAPH_ROW_H` 26 to 40, hollow `--success` dot for unpushed. The unpushed set comes from new `src/lib/gitTimeline.ts` (`unpushedHashes`, walks parents from the upstream's tip in the loaded page; falls back to the newest `ahead`). `parseRefs` moved there.
- Diverged: title row (name, "N files", Take newer for all, moved out of the group head); the "take newer automatically" checkbox is a plain `.orange-auto-row` line (not a second toolbar); direction chips are icons (↑ newer here, ↓ newer on host, + only here; B and D stay letters); the Host/Local bulk buttons in the head carry their word.
- Sessions: title row ("N live on host" or "N live on M machines", count, all-host-sessions toggle at the end). The machine head shows only with several machines. Bulk kills moved to an `.sp-foot` ("End sessions without a tab", "End all…"), one row per machine (label only with several machines); aria labels and the confirm dialog unchanged.
- Jobs: title row with queue count; workspace rows get a `.sp-bar` of remaining days (full at 30+ days, `WS_BAR_DAYS`), `warn`/`urgent` rows tinted `--warning-soft`, button reads "Extend…" (existing key `extendEllipsis`).
- Apps: title row + "N open"; letter avatars replace the window icon (icon kept as fallback); close/remove icons were already distinct.
- Agents: `SidePanelViewTitle` + `UntestedTag agents.stateGroups`; for the two computed sorts, `.agent-prompts-group` sections with `.sp-head` Needs you / Working / Finished / Idle (empty ones omitted); manual order stays one list. A decision row has `agent-prompts-tab--needs` (warning-soft) and an Open button (shown in both modes). No question text (no store holds it).

**Choices where the plan left room**: Git history rows made two-line (plan's "sub line"); Sessions foot is per machine; Diverged's auto checkbox kept as a plain line; WS bar scale 30 days.

**Gotchas**: `ProjectFilesView.tsx` edits are only from `view === "git"` down, plus one import line (`SidePanelViewTitle`, after the `TabArchiveList` import) and the `WS_BAR_DAYS` const after `SESSION_KIND_LABEL`; the merge may need both lines re-placed. `gitBtn`, `gitCleanNote` sit with the Git footer logic (inside the component, above the render). The file-tree.css `.orange-take-newer` rule is now unused by the Diverged view (left in place; file-tree.css is not mine). Agents CSS is in `projects-tabs.css`.

**Gates: skipped on the user's word** (a run was started and stopped by me before finishing). What did run: lint-fe, build (tsc 7 + bundles), clippy, clippy-dlib, clippy-dmn PASS, brand and whitespace PASS; vitest's `--changed` run showed 4 failing files, none mine and all present at base 40f09a6a6: `UntestedRegistry` (row `deckSpeakerApp.window` unused), `i18n.test` (deck keys missing in de/es/fr/it), `DeckPresentingSleepHold`, `DeckAudienceUnmount`. Touched/new test files run directly and green: GitStatusColors, GitHistory, GitTimeline (new), GitViewTitleRow (new, 7), DivergedViewTitleRow (new, 2), SessionsKillAll, JobsViewLayout, AppsViewParking, AgentSchedulesView (+3 group tests); the dirs git/remote/agents/files ran 2633 tests with only the (since updated) AgentSchedulesView sort test failing.

**Filemap rows to change** (`docs/filemap_frontend.md`): add `src/lib/gitTimeline.ts` (parseRefs, unpushedHashes: the history's "not pushed" set); `files/GitHistory.tsx` note the title row; `agents/AgentSchedulesView.tsx` note the state groups.

**Flagged for user**: history rows are taller (40 px, two lines); the Sessions foot reads "End all…" while the confirm button still says "Kill all"; Needs-you Open button appears under manual order too; click-through: Git title row on a dirty/ahead repo, clean repo lines, an unpushed commit's hollow dot, Diverged chips, Sessions foot on a remote with two machines, an expiring workspace, Agents groups with one tab waiting.


## Merge and final review (main agent)

Landed 2026-12-20 by cherry-pick onto `develop` in the order A, C, B. **Gates
skipped on the user's word**: no `scripts/gates.sh` run on the merged tree. What
did run: `tsc` (clean) and the 26 test files the three steps touched plus
`SteeringSidePanel` (228 tests, green after the fixes below).

- Conflicts with B (help paragraph, a comment and a duplicate import in
  `ProjectFilesPane`, the imports and counts block in `ProjectFilesView`): both
  sides kept; A's removal of `currentView`/`currentCount` kept.
- Two cross-step test fixes: `FileTreeRootTitle` passed the dock flag through a
  provider that A's wrapper now overrides (it passes `railViewSwitcher` now);
  `GitStatusColors` looked up the strip button by the exact name "Git", which B's
  badge word extends ("Git (changes to commit)").
- Dead CSS removed from `file-tree.css`: `.side-panel-source--compact`,
  `.side-panel-conn-logout`. Left: `.app-version-label`/`-commit` in `shell.css`
  (another tab owns it).
- Filemap rows applied as the three sections list them, plus the kit's row.

## Click-through steps (never run live)

Do each in Lantern and in Classic.
1. Local project, side panel open: the head is two lines (mark, name, ⋯; status
   words). ⋯ lists Open in <IDE> (if detected), Phone access…, Hide other
   projects, Project settings…, and the version line. Hover the name for the card;
   right-click it for the pill menu.
2. Rail: three groups with gaps; Git shows a dot while something is pending;
   Agents turns amber while an agent tab waits for a decision; keys 1–9 follow
   the new order while steering.
3. Files: the title row reads "Files / <folder>", the root crumb goes home; the
   thin column header sorts on click; + holds Import files…, Import folder…, Open
   in file manager, Recent downloads.
4. Hide a subwindow: the "1 hidden window" bar appears at the foot, collapsed;
   open it, rename / restore / close.
5. Remote project: the connection strip shows Connected, Remote | Local and ▶ host
   ▾ (Remote side only). Disconnect from ⋯; the strip turns amber with Connect,
   which opens the connect dialog. Diverged / Sessions numbers appear on the rail
   once read.
6. Git: title row with branch chip and ↑↓; one solid primary in the foot; on a
   clean repo the "Nothing to commit" line; an unpushed commit has a hollow dot.
7. Sessions foot: End sessions without a tab, End all… (confirm). Jobs: an
   expiring workspace is tinted with Extend…. Agents: Needs you / Working /
   Finished / Idle under the computed sorts; one flat list under manual order.
8. Remarks, To-do (progress bars), CLIs (cards, All projects), Archive (Today /
   This week / Older).
