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

_(implementer B)_

## C — Git, Diverged, Sessions, Jobs, Apps, Agents

_(implementer C)_

## Merge and final review (main agent)

_(pending)_

## Click-through steps (never run live)

_(filled at landing)_
