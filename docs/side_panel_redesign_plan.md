# Side panel redesign, round 2 — plan

Status: plan, being implemented 2026-12-20 by three implementers. Design canvas:
<https://claude.ai/artifact/9JwwFgbcZBi1z4d7V3eJt3>. Implementers can't open it, so
everything they need is written here. Handoff: `docs/side_panel_redesign_handoff.md`.
Builds on round 1 (`docs/files_panel_redesign_plan.md`, the `side-panel-kit.css` kit),
which stays in force wherever this plan doesn't say otherwise.

## Why

Round 1 made the rows and section heads consistent. The frame around them is now
the problem:

1. **Too many bands above the content.** Docked (`railViewSwitcher`), the panel
   stacks the project row (name, type tags, Hide-others, IDE, phone, gear). Then
   on a remote project a second line (Remote/Local, run-host picker, Log out).
   Then the `.side-dock-view` heading (view name, count, Files actions). Then the
   view's own `.sp-toolbar`, which repeats the view's name in most views. Then the
   Hidden subwindows list. That is 3–5 rows before the first item.
2. **Facts and switches look alike.** The type tags are labels; the four icon
   buttons beside them are unlabelled switches.
3. **The rail is one flat column of 11 views.** Project content, running things
   and app-wide views (CLIs, Archive) are mixed together. Badges are inconsistent:
   the rail has only the Git dot, the strip has counts on four views.
4. **Remote state is scattered** over four controls with no single status.
5. **Hidden subwindows are inserted between the header and the view**, so the list
   jumps when one is hidden.
6. **There are two footers**: the version row under every view, under the Git
   action bar too.

## Fixed decisions

Reviewers and implementers do not reopen these.

- **User decisions (2026-12-20):**
  - Scope is the frame **and** the view bodies.
  - The header's switches go into **one ⋯ menu**.
  - The rail gets **three groups**.
  - Three extras: **one remote connection strip**, **hidden subwindows as a bar at
    the panel's foot**, and **no version row** in release builds (the version goes
    into the ⋯ menu's footer).
- **Both UI styles.** Structure in `side-dock.css` / `files-panel.css`; Lantern's
  look in the side panel section of `lantern-chrome.css`. Classic must still work.
  The Files (Project) tab and the docked compact viewer render the same
  `ProjectFilesView` and must keep working (compact: no header row, as today).
- **One title row per view.** In the dock, the `.side-dock-view` heading row is
  removed. Each view's first `.sp-toolbar` is its title row:
  - It starts with `SidePanelViewTitle` (shared kit, below), then
    `.sp-toolbar-meta` (counts, branch), then `.sp-toolbar-end` (actions).
  - The Files view's row is the tree's breadcrumb row, with the root crumb reading
    the view name ("Files / sections").
  - A view never shows its name twice.
- **Header = two lines, no switches.**
  - Line 1: project name (hover card and right-click pill menu kept), then ⋯ at
    the right end.
  - Line 2: one quiet status line built from the same type tags, rendered as
    words joined by " · ". Each word keeps its tag's `title`, `onClick` and
    context menu. With a host tag, today's shortening rule stays (Git tag dropped,
    provider shortened).
  - A 24 px project mark (first letter, tinted with the project's pill colour,
    else `--accent-soft`/`--accent`) sits before the name for a project scope.
    Box and root scopes keep their icon.
- **⋯ menu** (`ContextMenuPortal`, shared menu frame; read the `add-menu` skill),
  only where the scope has a project. Its rows, each only where today's control
  shows:
  - Open in <IDE> (the `IdeMenuItems` rows).
  - Phone access… (opens today's `MobileAccessPicker` at the menu's position).
  - Hide other projects (a check row, `soloAvailable`).
  - Remote machines… (remote).
  - Disconnect from <host> (remote and connected; today's `logoutRemote`).
  - Project settings….
  - Footer row: `v<version> · <commit>`, muted, not a button. SidePanel passes
    the version string down; other hosts pass none.
- **Connection strip**: remote, non-box projects; one row under the header, above
  the view's title row, in every view.
  - Contents: status lamp + word (Connected / Connecting / Not connected, from
    `useRemoteBlocked`'s `remoteSshState`); then the `FileSourceSwitch` (not on a
    host-pinned project); then the `RunHostPicker`, on the Remote side only (as
    today), shown as a ▶ glyph + host name ▾ with the full sentence as `title`.
  - Connected: `--success` soft tint. Not connected: `--warning` soft tint and a
    **Connect** button that runs the primary host's existing user-initiated connect
    path (a click, so it may prompt — find what the pill or the Remote machines
    window's Connect… uses; never a new connect path).
  - The compact viewer's `side-panel-source--compact` row becomes this strip,
    without the Connect button only if wiring it there needs more than the shared
    component.
- **Hidden subwindows** move from under the header to the bottom of the panel,
  above the footer slot.
  - Collapsed by default: one line, "N hidden windows", with the rolled-up status
    dot, opening upward.
  - The rows keep rename / restore / close.
  - The `▸ ▾ ⊞` text glyphs become `Icon.tsx` icons.
- **Version row**: release builds render no footer row. DEV builds keep today's
  footer (TTY rate, renderer RSS, DEBUG badge) and drop the version from it.
  `shell.css` is claimed by another tab: **do not edit it**.
- **Files actions**: Search and Refresh stay as icons. Import files…, Import
  folder…, Open in file manager and Show Downloads go into one `+` menu (the Import
  menu grows; Downloads becomes a check row).
- **Rail groups**: `SIDE_PANEL_VIEWS` gains `group: "project" | "running" | "app"`,
  in this order:
  - project: Files, Git, Remarks, To-do, Diverged
  - running: Agents, Apps, Sessions, Jobs
  - app: CLIs, Archive

  The rail and the Files-tab strip draw a 1 px hairline gap between groups. Slot
  keys (`SideViewKey`, 1–9) follow the new order.
- **One badge rule** on the rail and the strip:
  - A number for things to act on: Diverged files, live Sessions, queued Jobs.
  - A dot for state: Git next step (today's colour), Agents amber while any of the
    scope's agent tabs needs a decision.
  - Archive gets no badge.
  - A number not yet known is omitted, never shown as 0.
  - Counts reach the rail through a small store the panel writes
    (`stores/sidePanelCounts.ts`, per scope, last known value).
- **State is a word, never only a colour**, everywhere. Red (`--danger`) only for
  errors and destructive actions.
- **Tokens only** (no hex in CSS/TSX), existing classes before new ones; new shared
  parts go in `side-panel-kit.css`. Glyphs from `common/icons/Icon.tsx`.
- **No behaviour change** beyond what a step names. All of these stay:
  - selection, drag, context menus
  - steering (`data-entry-path`, `data-steer-*`, `steeringSidePanel.ts`)
  - probes gated on connected, `PaneVisibleContext` gating
  - the Git commit flow (generate → confirm)
- **Strings** through `useT()`; new keys in `en.ts` **and** de/es/fr/it, beside the
  view's existing keys.
- **Untested pills** (new behaviour only; a restyle gets none), each with a
  `src/lib/untested.ts` row: `sidePanel.projectMenu` (A), `sidePanel.connectionStrip`
  (A), `sidePanel.railBadges` (B), `agents.stateGroups` (C).
- **Help**: each step adds or edits its paragraph in `docs/help/tabs-and-panels.md`
  (side panel section). Another session may have that file dirty; edit only your
  paragraphs.
- **Left out on purpose:** Archive kind filter chips, Git diffstat numbers, a
  question preview in Agents unless the text is already in a store (step C).

## Shared kit (landed first, by the main agent)

- `src/components/files/SidePanelViewTitle.tsx`:
  `<SidePanelViewTitle view count? flag? children?>`. It renders
  `<h2 class="sp-toolbar-title sp-view-title" data-view>` with the view's label
  from `SIDE_PANEL_VIEWS`, an `.sp-count` when `count > 0`, and a state dot for
  `flag`.
- `SidePanelDockContext` (boolean): `ProjectFilesView` provides it as
  `railViewSwitcher`. Inside the dock the title also gets `side-dock-view-title`
  and `tabIndex=-1`, which is what `steeringSidePanel.ts` keys on (`VIEW_TITLE`).
  Outside the dock steering keeps walking the strip.
- CSS `.sp-view-title`, `.sp-view-title-flag` in `side-panel-kit.css`.
- Test `src/__tests__/files/SidePanelViewTitle.test.tsx`.

## Agent steps

| Step | What | Files it owns |
| --- | --- | --- |
| A | Frame: header, ⋯ menu, connection strip, hidden-windows bar, footer, removal of the `.side-dock-view` row, Files `+` menu | `ProjectFilesView.tsx` from the `settingsButton` definition through the compact source row (just above the view strip `{!railViewSwitcher && …}`), the `{hidden}` / `footer` / `cover` placement in the container, and the `SidePanelDockContext` provider; `layout/SidePanel.tsx`; new `files/ProjectMenu.tsx`, `files/ConnectionStrip.tsx`; `side-dock.css` (head rules, not the rail rules); `lantern-chrome.css` side panel head rules; `files-panel.css` header, source and `hidden-subwindows` rules |
| B | Rail groups + badges + counts store; strip groups; Files title row (breadcrumb root + narrow column header); Remarks, To-do, CLIs, Archive bodies | `files/sidePanelViews.ts`; `layout/AppShell.tsx` (rail only); `side-dock.css` rail rules; new `stores/sidePanelCounts.ts`; in `ProjectFilesView.tsx` only the view strip block and one effect that writes the counts next to `viewCount`; `files/FileTree.tsx` toolbar/breadcrumb/column header; `file-tree.css`; `files/RemarksPane.tsx`, `files/DevTodoView.tsx`, `agents/CliOverviewView.tsx`, `tabs/TabArchiveList.tsx` + their CSS |
| C | Git, Diverged, Sessions, Jobs, Apps bodies; Agents view | `ProjectFilesView.tsx` **from** the `view === "git"` block down; `files/GitHistory.tsx`, `files/GitChangeTree.tsx`, `SyncHostOnlyFiles.tsx`, `SyncMirrorSkips.tsx`; `agents/AgentSchedulesView.tsx`; their rules in `files-panel.css` and the agents CSS |

### A — frame

1. Provide `SidePanelDockContext` (`value={!!railViewSwitcher}`) around the
   container's children. Delete the `.side-dock-view` block (title, count, Git
   flag, `filesActions`, the `lantern.sidePanel` pill). The Files actions now reach
   the tree's toolbar row the way the Files tab's do (`toolbarActions` / tree
   toolbar end); check the dock path renders them there. Remove the
   `lantern.sidePanel` row from `untested.ts` only if nothing else uses it.
2. Header per the decisions: the mark, name, status line from `headerTags`, and ⋯
   (`ProjectMenu.tsx`). The phone, Hide-others, IDE and gear buttons and the
   Log out button leave the header. Today's popovers stay mounted where they are
   (`MobileAccessPicker`, `ScaffoldTagPopover`, the SSH tag menu, settings window);
   the menu only opens them.
3. `ConnectionStrip.tsx` per the decisions, in the full header's second line and in
   the compact source row.
4. `SidePanel.tsx`: move `hidden` to the foot (a new `ProjectFilesView` slot or the
   existing one placed at the bottom). Collapsed by default, icons not glyphs.
   Footer: DEV-only meters, no version. Pass the version string (`APP_VERSION` and
   `buildCommit`) for the ⋯ menu's footer.
5. Files `+` menu: Import files…, Import folder…, Open in file manager, Show
   Downloads (check). Each row only where today's button shows.
6. CSS: `side-dock.css` (Classic structure) and `lantern-chrome.css` for the new
   head. The two lines plus the strip take at most 76 px above the first title row
   on a local project.
7. Tests: update what asserts the old header, `.side-dock-view`, hidden-subwindows
   and footer markup. Add tests for the ⋯ menu rows per scope, the strip's three
   states, and the hidden bar collapsed by default.

### B — rail, strip, counts, Files title row, four views

1. `sidePanelViews.ts`: add `group` and the new order (rail and strip both render
   from it). `availableSidePanelViews` is unchanged.
2. `AppShell.tsx` rail: a group gap between groups (a hairline `role="separator"`),
   number badges (`.sp-count`-like chip at the button's top right) and dots per the
   badge rule. Agents' dot comes from the activity store's per-scope decision
   attention (`attentionByScope` or the like; find it). Keep the hover-dwell /
   click / steering behaviour.
3. `stores/sidePanelCounts.ts`: `{ byScope: Record<string, { diverged?, sessions?,
   jobs? }> }` and a setter. `ProjectFilesView` writes it from `viewCount`'s inputs
   when they change: one effect, keyed by scope. Jobs may keep reading
   `useHpcJobsStore` if that is already the rail's source.
4. Strip (`.side-panel-views`, Files tab): the same group gaps; the counts already
   there follow the badge rule (Archive loses its count badge).
5. `FileTree.tsx` toolbar: in a host that gives a root label (new prop, e.g.
   `rootLabel`), the root crumb shows that label wrapped in `SidePanelViewTitle
   view="files"` instead of ⌂. The rest of the crumbs follow as today. The folder
   total and the narrow sort control move to a quiet one-line column header under
   the toolbar ("Name ↓" … total), the same element the ≥ 720 px wide layout
   already uses, cut to Name + Size when narrow. Clicking the header cell sorts
   (round 1 behaviour).
6. Remarks: `SidePanelViewTitle` + counts in `.sp-toolbar-meta`; remark text wraps
   in full (no ellipsis), the line/section under it; done rows struck through and
   muted.
7. To-do: title row with "N open · N done"; group heads get a 60 px progress bar
   (`.sp-bar` variant) and "N of M done". The body's markdown and write-back stay
   unchanged.
8. CLIs: the title row gets an "All projects" pill and the read time. Each CLI is a
   card on `--bg-panel-raised` (or the nearest surface token) with a meter grid:
   label · bar · percent, the reset text under it. No ≥ 90 % colour.
9. Archive: title row with count, a search icon that toggles today's filter field,
   and Delete all as an icon. Rows grouped Today / This week / Older (Older folded),
   each with its kind icon, name, "kind · time" and a Restore icon button.
10. Tests: rail order and groups, badge rule (number vs dot vs none, unknown
    omitted), the counts store, breadcrumb root label, Archive day groups.

### C — Git, Diverged, Sessions, Jobs, Apps, Agents

1. Git title row: `SidePanelViewTitle view="git" flag={gitPendingColor}`, the
   branch control (whatever `GitHistory` shows today for branch / worktree) as a
   chip, ↑n ↓n in `.sp-toolbar-meta`, and Refresh. It replaces the top of
   `GitHistory`'s current toolbar; nothing is lost.
2. Git foot: keep the buttons and logic; drop the coloured `git-step-dot` spans
   (the words carry it). The primary is the solid accent button, the rest quiet.
   Any test reading the `*-bar` test ids is updated to read the button.
3. Git clean states as an `.sp-note`-style tinted line above the history: "Nothing
   to commit. N commits not on <upstream> yet." / "Nothing to commit, in step with
   <upstream>.", only when the status is known.
4. Git history rows as a timeline (dot + rail); unpushed commits get a hollow
   `--success` dot and "not pushed" in their sub line. The commit textarea gets a
   card look with a "Commit message" label. Flow unchanged.
5. Diverged: title row with "N files" and "Take newer for all". Group heads with
   their bulk action words; rows with a direction chip (↑ newer here, ↓ newer on
   host, + only here; the word in `title`), times in the sub line when the data has
   them.
6. Sessions: title row "N live on <host>". Agents / Shells / Other sub-heads with
   counts; status words. The bulk kills move to an `.sp-foot`: "End sessions
   without a tab" (today's kill-closed) and "End all…" (danger text, existing
   confirm).
7. Jobs: Queue before Workspaces; state chips (`R`, `PD`, …) with the state word in
   `title`, elapsed time as meta. A workspace row shows remaining days as a bar.
   An expiring one is tinted `--warning` soft with Extend….
8. Apps: title row with "N open". The two existing sections get avatar letters;
   close and remove keep distinct icons.
9. Agents: group heads Needs you / Working / Finished / Idle (the existing
   `AgentState`), in that order, for every sort except the manual order, which
   stays one reorderable list. Rows in "Needs you" get a `--warning` soft tint and
   an Open (jump) button. Show the question text only if a store already holds it.
   Pill `agents.stateGroups`. The schedule proposals stay.
10. Tests: Git clean-state lines, timeline unpushed marker, Sessions foot actions,
    Agents grouping (and none under manual order).

## Organisation

The main agent lands the kit, this plan and the handoff on `develop`, then runs
**three implementers in parallel** (the user's command, 2026-12-20), one per
step, each in its own worktree. Plan review and final review are the main
agent's.

Each implementer:
- `git reset --hard develop` first: the worktree starts at `origin/main`.
- `cp -al <main checkout>/node_modules node_modules` (never a symlink; check the
  test count, not only the exit code).
- Edits only its files. On a shared file (`en.ts` and the other dictionaries,
  `untested.ts`, `docs/help/tabs-and-panels.md`, `side-dock.css`,
  `ProjectFilesView.tsx`), it adds only beside its own region.
- Runs `scripts/gates.sh` (build, test, lint, brand-check).
- Commits green on its branch.
- Fills its section of the handoff.

It does not touch `docs/filemap_frontend.md`: it lists the rows to change in the
handoff, and the main agent applies them at merge.

The main agent cherry-picks A, then B, then C onto `develop` and resolves overlaps.
Before landing, it greps `develop` for every new class name and i18n key (another
session may have added the same one).

## Verification

Per step: `scripts/gates.sh`, tests updated with the markup they assert and added
for new behaviour (listed per step). After landing: the gates on the merged tree,
a final review over the range. Never run live: the handoff ends with click-through
steps for the user.
