import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ProjectFilesPane,
  useBoxRoots,
  useRemoteBlocked,
} from "./ProjectFilesPane";
import { ConnectionStrip } from "./ConnectionStrip";
import { ProjectMenu } from "./ProjectMenu";
import { SidePanelDockContext } from "./SidePanelViewTitle";
import { ProjectFilesSettingsDialog, useProjectFileFilters } from "./ProjectFilesSettings";
import { useImportDrop } from "./importDrop";
import { AppsView } from "./ProjectFilesApps";
import { DivergedView, useProjectDiverged } from "./ProjectFilesDiverged";
import { SessionStatsCard, SessionsView, useProjectSessions } from "./ProjectFilesSessions";
import { JobsView, WorkspaceExpiryBanner, useProjectJobs } from "./ProjectFilesJobs";
import { GitView } from "./ProjectFilesGit";
import { useProjectGitActions } from "./useProjectGitActions";
import { useProjectGitBar, useProjectGitFollow } from "./useProjectGitBar";
import { logoutRemote, useProjectsStore } from "../../stores/projects";
import { usePillMenuRequestStore } from "../../stores/pillMenuRequest";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { useWindowsStore } from "../../stores/windows";
import { useWorkspaceCaps } from "../../lib/workspaceCaps";
import type { FilesPanelView, ProjectEntry } from "../../types";
import type { TreeSortKey } from "./useFileTreeRows";
import { readDownloadsShown, writeDownloadsShown, type DownloadsHost } from "../../lib/projects/downloadsShown";
import { projectTypeTags, providerName } from "../projects/projectTypeTags";
import { primaryCategoryColor, projectCategories } from "../../lib/theme/categoryColor";
import { ScaffoldTagPopover } from "./ScaffoldTagPopover";
import { AgentPrivacyDialog } from "../projects/AgentPrivacyDialog";
import { ProjectHoverCard, useProjectHoverCard } from "../projects/ProjectHoverCard";
import { useRemoteMachinesStore } from "../../stores/remote/remoteMachines";
import { UntestedTag } from "../common/UntestedTag";
import { FloatingBanners } from "../common/FloatingBanners";
import { AgentSchedulesView } from "../agents/AgentSchedulesView";
import { CliOverviewView } from "../agents/CliOverviewView";
import { useDialogs } from "../common/PromptDialogs";
import { ensureMobileSessions } from "../mobile/mobileSessionGate";
import { ROOT_SCOPE, useTabsStore } from "../../stores/tabs";
import { useRemoteStatusStore, sshOf } from "../../stores/remote/remoteStatus";
import { useHostSessions, useHostSessionsStore } from "../../stores/remote/hostSessions";
import { useMobileHostStatus } from "../../stores/mobileHostStatus";
import { slurmAvailable } from "../../lib/remote/hpc/slurm";
import { useHpcJobsStore } from "../../stores/remote/hpc/hpcJobs";
import { useSettingsStore } from "../../stores/settings";
import { useT } from "../../lib/i18n";
import { useExperimental } from "../../lib/experimental";
import { useProjectRemarksStore } from "../../stores/projectRemarks";
import { RemarksPane } from "./RemarksPane";
import { DevTodoView, useDevTodoAvailable } from "./DevTodoView";
import { availableSidePanelViews, sidePanelViewAvailable, type SidePanelViewGates } from "./sidePanelViews";
import { SideViewKey } from "./SideViewKey";
import { sidePanelBadgeOf, withBadgeWord } from "./SidePanelViewBadge";
import { useSidePanelCountsStore } from "../../stores/sidePanelCounts";
import { useActivityStore } from "../../stores/activity";
import { CheckIcon, GearIcon, HexagonIcon, RefreshIcon, SearchIcon } from "../common/icons/Icon";
import { PlusIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";
import { MOBILE_ACCESS_KEY, MOBILE_DEVICES_KEY, MOBILE_HOST_KEY } from "../../lib/brand";
import { MobileAccessPicker, HOST_REACH_KEY, phoneReachHost, phoneReachLabel } from "../mobile/MobileAccessPicker";
import { isHostPinned } from "../../lib/projectTabHost";
import { setBarSolo, useBarHidden } from "../../lib/projects/barHidden";
import { useBoxSliceStore } from "../../stores/boxSlice";
import { phoneReach, usePairedPhones } from "../mobile/usePairedPhones";
import { useTabArchive } from "../../stores/tabArchive";
import { TabArchiveList } from "../tabs/TabArchiveList";
import { isServerClient } from "../../lib/transport/linkState";

type View = FilesPanelView;

/**
 * The shared file view rendered by BOTH the side panel (`SidePanel`) and the
 * Files (Project) tab (`ProjectFilesTab`) — the view switcher (Files / Git /
 * Apps / Orange), the inline git action bar, the git history,
 * the tracked-windows list, the diverged (orange) list, the type tags, hover
 * card and SSH logout, plus the settings dialog. One component, so the panel and
 * the tab can never drift into two different file *viewers* of the same project
 * — exactly as `ProjectFilesPane` already unifies the tree itself.
 *
 * What each host still owns is what must differ: identity (the panel keys off the
 * active project, a tab off its own scope), the browsed folder (the panel's lives
 * in the projects store, a tab's on its `TabEntry`), where the Remote/Local
 * switch's `useFileSource` hook lives, and the panel-only window chrome (pin,
 * resize border, the "Hidden subwindows" list) which comes in through the
 * `resizeHandle` / `pin` / `hidden` / `footer` ReactNode slots — meaningless in
 * a tab, so a tab simply passes none.
 */
export interface ProjectFilesViewProps {
  /** The scope: a project id, a `box:<id>` scope, or "root". */
  scope: string;
  /** The project's id (was `activeId` in the panel); null in root scope. */
  projectId: string | null;
  /** The project (was `activeProject`); null in root/box scope. */
  project: ProjectEntry | null;
  /** The tree root. */
  projectDir: string;

  /** The browsed folder (host-owned so two views of one project don't yank each
   *  other around). */
  folder: string;
  onFolderChange: (folder: string) => void;

  /** Which side of a remote project the files view shows — the host over SFTP
   *  ("Remote") or the synced mirror ("Local"). The host owns `useFileSource`. */
  source: "remote" | "local";
  setSource: (s: "remote" | "local") => void;

  /** Whether this view is live/visible. Gates git + windows probes and the pill
   *  dirty-dot write, so a closed panel / background tab never churns them. */
  active: boolean;
  /** Whether the tree (and its fs-watch) is mounted. Forwarded to
   *  `ProjectFilesPane`. */
  mountTree: boolean;

  /** Compact mode: strip the project-name/tags/source-switch/git-bar header row
   *  — the view-switcher toolbar (Files/Git/
   *  Search/Apps/±/sessions/jobs/import/etc.) and every view it switches to
   *  render identically to the full chrome. The sync + sort rows
   *  (`ProjectFilesPane`) are still stripped, so the tree's find-files search
   *  stays topmost there. Set only by the docked subwindow viewer
   *  (`SubwindowFilesSidebar`); the side panel and the Files (Project) tab
   *  leave it unset and keep the full chrome. */
  compact?: boolean;

  /** Host callback for the tree's "Open in a new tab"; omitted where a tab can't
   *  be owned (a box root, a popout on a streamed tab copy). */
  onOpenFolderTab?: (relPath: string) => void;

  /** The host controls the outer container's own identity (slide-in panel vs.
   *  flex tab, width, resize transitions, hover-reveal handlers); this component
   *  appends the drop classes and spreads the import-drop handlers onto it. */
  containerClassName: string;
  containerStyle?: React.CSSProperties;
  containerProps?: React.HTMLAttributes<HTMLDivElement>;

  /** Panel-only fragments interleaved with the shared DOM (undefined in a tab). */
  resizeHandle?: React.ReactNode;
  pin?: React.ReactNode;
  /** Panel-only: the hidden-subwindows bar, drawn at the panel's foot above `footer`. */
  hidden?: React.ReactNode;
  /** Panel-only: drawn over the whole viewer, which stays mounted under it
   *  (the Reader's chat beside Diffs or Data, `ReaderSideChat`). */
  cover?: React.ReactNode;
  /** Panel-only bottom frame chrome, rendered outside the scrollable viewer. */
  footer?: React.ReactNode;
  /** The side panel's views are switched on its activity rail: it takes the
   *  place of the view strip, and each view's own title row names the view
   *  (`SidePanelDockContext`). */
  railViewSwitcher?: boolean;
  /** `v<version> · <commit>`, the ⋯ menu's footer line. Only the docked side
   *  panel passes it. */
  version?: string;

  /** Host-owned view switcher selection. The side panel passes these so the view
   *  survives what remounts this component — a project switch (the panel is keyed
   *  by project id) and a relaunch (it lands in `settings.side_panel_view`). A
   *  host that passes neither keeps the view in local state, defaulting to Files,
   *  which is what a Files (Project) tab and the docked subwindow sidebar want:
   *  each of those is opened for a folder, not resumed. */
  view?: View;
  onViewChange?: (view: View) => void;

  /** Which host kind's remembered Downloads-section state this viewer seeds
   *  from and writes back (`lib/projects/downloadsShown`; shown by default).
   *  Unset (the docked compact column) → hidden, not remembered: that column
   *  has no toolbar to bring the section back once closed. */
  downloadsHost?: DownloadsHost;
  /** The side panel's viewer: its trees take an agent tab's Ctrl+click reveal
   *  (`stores/sidePanelReveal`). */
  takeReveals?: boolean;
}

/** The viewer, with the dock flag its view titles read (`SidePanelViewTitle`). */
export function ProjectFilesView(props: ProjectFilesViewProps) {
  return (
    <SidePanelDockContext.Provider value={!!props.railViewSwitcher}>
      <ProjectFilesViewBody {...props} />
    </SidePanelDockContext.Provider>
  );
}

function ProjectFilesViewBody({
  scope,
  projectId,
  project,
  projectDir,
  folder,
  onFolderChange,
  source,
  setSource,
  active,
  mountTree,
  onOpenFolderTab,
  containerClassName,
  containerStyle,
  containerProps,
  resizeHandle,
  pin,
  hidden,
  cover,
  footer,
  compact,
  railViewSwitcher = false,
  version,
  view: hostView,
  onViewChange,
  downloadsHost,
  takeReveals = false,
}: ProjectFilesViewProps) {
  const t = useT();
  // Sessions/Jobs/workspaces ask their questions in the panel's own chrome, the
  // one the file tree below them already uses — not in WebKitGTK's native boxes,
  // which arrive themeless and titled with the page origin.
  const { promptText, confirmAction, chooseOption, showMessage, dialogs } = useDialogs();
  const { windows, refresh, closeApp } = useWindowsStore();
  // The Apps view shows THIS scope's launches only — the store holds every
  // scope's slice (it is shared by all mounted viewers), so filter per render.
  const scopedWindows = useMemo(
    () =>
      windows
        .filter((w) => (w.project_id ?? null) === (projectId ?? null))
        .sort((a, b) => a.opened_at - b.opened_at),
    [windows, projectId],
  );
  // Whether a project switch hides these apps (one fetch per session).
  const workspaceCaps = useWorkspaceCaps();
  const remarksEnabled = useExperimental("project_remarks");
  // The checkout's todo groups; only a dev build has a checkout to read.
  const devTodo = useDevTodoAvailable();
  // A box scope shows a multi-root file view (the box folder + every member
  // project's root) instead of one project tree; the pane renders it. Read here
  // rather than beside the tree because the view switcher below gates half its
  // buttons on it.
  const { activeBox } = useBoxRoots(scope);
  // Whether the primary host has SLURM — the Jobs button's gate. Declared up
  // here with the other view gates; the probe that sets it lives with the rest
  // of the Jobs code further down.
  const [slurmSupported, setSlurmSupported] = useState(false);
  // The view switcher's selection. Held here even when a host persists it (the
  // `view`/`onViewChange` props) so a click paints immediately rather than after
  // the host's write has come back — the host's value is folded in whenever it
  // CHANGES, which covers both a settings load that lands after this mounted and
  // the write-back of a click.
  const [localView, setLocalView] = useState<View>(hostView ?? "files");
  const [seenHostView, setSeenHostView] = useState(hostView);
  if (hostView !== seenHostView) {
    setSeenHostView(hostView);
    if (hostView !== undefined) setLocalView(hostView);
  }
  const requestedView = localView;
  const setView = useCallback(
    (next: View) => {
      setLocalView(next);
      onViewChange?.(next);
    },
    [onViewChange],
  );
  // What is actually shown. A stored view whose toolbar button this project
  // doesn't have — Orange/Sessions off a remote project, Jobs off a SLURM host,
  // Remarks with the flag off — would otherwise be a room with no door out, and
  // SLURM support in particular is only known one async probe after mount. So
  // the unavailable view *renders* as Files while the stored value stays put:
  // switch back to a remote project, or let the probe land, and it returns.
  // No local copy (`isHostPinned`: a VM, or a remote project created without
  // one): no Local side, no mirror views, no ⧉ — the host is the only tree.
  const hostPinned = isHostPinned(project);
  const viewGates: SidePanelViewGates = {
    inBox: !!activeBox,
    projectId,
    remote: !!project?.remote,
    mirror: !hostPinned,
    slurm: slurmSupported,
    remarks: remarksEnabled,
    todo: devTodo,
  };
  const view: View = sidePanelViewAvailable(requestedView, viewGates) ? requestedView : "files";
  useEffect(() => {
    if (active && remarksEnabled && projectId && projectDir) {
      void useProjectRemarksStore.getState().load(projectId, projectDir);
    }
  }, [active, remarksEnabled, projectId, projectDir]);
  const [showSettings, setShowSettings] = useState(false);
  // Toggles the Downloads section stacked below the file tree (fast-copy of
  // recent downloads into the project). Toolbar ⬇⬇ button; files view only.
  // Remembered per host kind, so a project switch or relaunch keeps it.
  const [showDownloads, setShowDownloadsState] = useState(() =>
    downloadsHost ? readDownloadsShown(downloadsHost) : false,
  );
  const setShowDownloads = (shown: boolean) => {
    setShowDownloadsState(shown);
    if (downloadsHost) writeDownloadsShown(downloadsHost, shown);
  };
  // The in-tree search box's fold, hoisted out of FileTree so its 🔍 can live in
  // the toolbar row beside Files/Git/Apps: closed (the default) the tree spends
  // no row at all on search chrome, which in the side panel's width is the
  // difference between seeing three more files and not. ↻ moved up with it —
  // the two shared the tree's row, and leaving refresh behind would have kept
  // that row alive for one button. It reaches the tree as a bumped counter.
  const [searchOpen, setSearchOpen] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const mobileHostEnabled = useSettingsStore((s) => s.settings?.[MOBILE_HOST_KEY]?.enabled ?? false);
  const setProjectMobileAccess = useProjectsStore((s) => s.setProjectMobileAccess);
  // Every project type may be shared with the phone: the Mobile switch is the
  // whole consent. What the phone then reaches differs by type (`mobileHost`).
  const mobileEligible = !!projectId && !!project;
  const mobileHost = phoneReachHost(project);
  const [mobileAccessBusy, setMobileAccessBusy] = useState(false);
  const [mobileAccessError, setMobileAccessError] = useState<string | null>(null);
  // Kept here (not in the pane): the pane unmounts while the view shows Git or
  // Search, and the chosen sort must survive the trip back to Files.
  const [sortKey, setSortKey] = useState<TreeSortKey>("name");
  const [descending, setDescending] = useState(false);

  // The Mobile host is machine-wide, but enabling its deliberately narrow
  // terminal surface is a per-project decision. Keep the quick toggle out of
  // the viewer until the host is actually reachable, matching the header's
  // green Mobile indicator rather than trusting its persisted enabled setting.
  // The reading is the header's own shared poll (`stores/mobileHostStatus`).
  const mobileStatusWanted = active && mobileHostEnabled && mobileEligible;
  const mobileHostStatus = useMobileHostStatus(mobileStatusWanted);
  const mobileHostConnected = mobileStatusWanted && (mobileHostStatus?.running ?? false);

  const mobileAccessOn = project?.[MOBILE_ACCESS_KEY] ?? false;

  // The phone button opens the per-phone picker rather than toggling: which
  // paired phones reach the project is part of the same decision. The picker
  // writes each choice itself (All → every phone, ticks → that list, Turn off).
  const [mobilePicker, setMobilePicker] = useState<{ x: number; y: number } | null>(null);
  const mobileDevices = project?.[MOBILE_DEVICES_KEY];
  // Paired phones only matter here for a list's count in the button's title:
  // read them while that button shows one, and again when the picker closes.
  const { phones: pairedPhones } = usePairedPhones(
    `${mobilePicker !== null}:${JSON.stringify(mobileDevices ?? null)}`,
    active && mobileHostConnected && mobileEligible && mobileAccessOn && mobileDevices !== undefined,
  );
  const mobileReach = phoneReach(mobileAccessOn, mobileDevices, pairedPhones);
  const applyMobileAccess = async (enabled: boolean, devices: string[] | null) => {
    if (!projectId) return;
    setMobileAccessBusy(true);
    setMobileAccessError(null);
    try {
      // Switching on without persistent local sessions (Windows: the session
      // host) asks to turn them on instead of failing; a no leaves it off.
      if (enabled && !mobileAccessOn && !(await ensureMobileSessions(confirmAction))) return;
      await setProjectMobileAccess(projectId, enabled, devices);
    } catch (reason) {
      setMobileAccessError(String(reason));
      throw reason;
    } finally {
      setMobileAccessBusy(false);
    }
  };

  // Whether the project is missing scaffold files — drives the "no scaffold"
  // type tag shown beside its name, mirroring ProjectPill's hover tags.
  const [scaffoldMissing, setScaffoldMissing] = useState(false);
  // The "no scaffold" tag's popover (missing defaults + Repair), anchored under the tag.
  const [scaffoldTagMenu, setScaffoldTagMenu] = useState<{ x: number; y: number } | null>(null);
  // The "local only" tag opens the project's Agent privacy switch.
  const [showAgentPrivacy, setShowAgentPrivacy] = useState(false);
  const [scaffoldProbe, setScaffoldProbe] = useState(0);
  const localFile = project?.local_file;
  // Remote git/endings probes dispatch over SSH/SFTP via SYNCHRONOUS Tauri
  // commands (run on the main thread). Calling them while the pool is down blocks
  // on the dead session and freezes the window, so suppress them until the remote
  // project is connected. Local projects are never blocked.
  const { remoteSshState, remoteBlocked } = useRemoteBlocked(projectId, !!project?.remote);
  // Which endings/paths the tree hides, from the project's own project.json —
  // shared with the side panel, so both views hide the same files.
  const filters = useProjectFileFilters({ localFile, projectDir, remoteBlocked, scanEndings: showSettings });

  const git = useProjectGitBar({ projectId, project, projectDir, folder, view, active, remoteBlocked });
  const { effectiveGitRoot, refreshGit } = git;

  const diverged = useProjectDiverged({ t, projectId, project, projectDir, active, view });
  const { syncMap, orangeFiles, newLocalFiles } = diverged;

  // Persistent (tmux) sessions on the project's hosts (TODO #85): a session
  // outlives the tab that started it, so a host can hold runs no open tab points at
  // (a crashed/relaunched Tabtivity, another machine, a hand-started `tmux`). This list
  // makes them discoverable and reattachable — the primary UI surface for the
  // feature. **Multi-host**: aggregated across the primary AND every connected
  // worker, each row tagged with its host; polled while this view is active (rides
  // each host's pooled ControlMaster). An absent tmux / no server yields nothing.
  //
  // The list, its poll and its toggle all live in `stores/remote/hostSessions`, NOT
  // here: this component is rendered by the side panel, by every Files (Project)
  // tab and by every subwindow's docked column at once, and a per-instance poll
  // meant one `tmux ls` per host per surface every 7s — and, worse, that a
  // session killed in one surface sat on in the others until their own interval
  // came round. The store keeps one reading per project, refcounted by the
  // surfaces showing it (`active` decides whether this one subscribes at all), so
  // every viewer reads the same rows and a kill/rename lands in all of them.
  const sessionRows = useHostSessions(projectId, active && !!project?.remote);
  // The scope's archived tabs (`stores/tabArchive`): the Archive view's count.
  const archivedTabs = useTabArchive(scope, active);
  const sessions = useProjectSessions({
    t, scope, projectId, project, projectDir, sessionRows, confirmAction, promptText,
  });
  const { sessionTooltip } = sessions;

  // Primary connectivity, so probes/polls re-run the moment it connects.
  const primaryConn = useRemoteStatusStore((s) => sshOf(s, projectId ?? "", "primary"));
  const primaryReady = !project?.remote || primaryConn === "connected";
  useEffect(() => {
    if (!active || !projectDir || !primaryReady) {
      setSlurmSupported(false);
      return;
    }
    let cancelled = false;
    slurmAvailable(projectDir)
      .then((info) => {
        if (cancelled) return;
        setSlurmSupported(info.available);
        if (projectId) useHpcJobsStore.getState().setSlurm(projectId, info.available);
      })
      .catch(() => { if (!cancelled) setSlurmSupported(false); });
    return () => { cancelled = true; };
  }, [active, projectDir, primaryReady, projectId]);
  const jobs = useProjectJobs({
    t, scope, projectId, project, projectDir, active, view, slurmSupported, primaryReady,
    confirmAction, promptText, showMessage,
  });
  const { jobRows, jobsKnown, warnExpiry, projectWs } = jobs;

  // Resolve the scaffold-missing flag whenever the project changes. Failures
  // fall back to "present" so a probe error doesn't flash the tag.
  useEffect(() => {
    if (!projectId) {
      setScaffoldMissing(false);
      return;
    }
    // Only a shown view asks (the panel stays mounted while closed, and every
    // project switch remounts it); a hidden one asks when it is shown.
    if (!active) return;
    let cancelled = false;
    invoke<boolean>("project_scaffold_missing", { projectId })
      .then((v) => { if (!cancelled) setScaffoldMissing(v); })
      .catch(() => { if (!cancelled) setScaffoldMissing(false); });
    return () => { cancelled = true; };
  }, [projectId, scaffoldProbe, active]);

  const typeTags = project
    ? projectTypeTags(project, scaffoldMissing, t, {
        // Only a local scaffold can be repaired from here (a host-pinned
        // project's lives on the host; the backend answers it has no target).
        onScaffoldClick: projectId && !project.remote?.remote_only
          ? (ev) => {
              const r = ev.currentTarget.getBoundingClientRect();
              setScaffoldTagMenu({ x: r.left, y: r.bottom + 4 });
            }
          : undefined,
        onLocalOnlyClick: projectId && !isServerClient() ? () => setShowAgentPrivacy(true) : undefined,
      })
    : [];

  // Right-click menu on the SSH (remote) tag: open the one unified "Remote machines"
  // hub, which connects/manages every host and adds workers
  // (docs/multi_host_remote_plan.md).
  const openRemoteMachines = useRemoteMachinesStore((s) => s.open);
  const [sshTagMenu, setSshTagMenu] = useState<{ x: number; y: number } | null>(null);

  // Import button's Files.../Folder... menu — same portal+backdrop pattern as
  // the SSH tag's context menu above.
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);

  // Same hover card as the project pill, shown when hovering the project name
  // here — minus the type tags, which already sit beside the name below.
  const nameHover = useProjectHoverCard(project ?? undefined);
  const leftDockedPanel = containerClassName.includes("side-panel left");

  // The root scope's own tree (`~/tabtivity/root`): a real folder with no project
  // record behind it — no project.json, no git provider, no settings dialog — so
  // it is named for what it is rather than falling back to a bare "Files". The
  // check is the scope's, not "no project": a box scope has none either.
  const isRootScope = !project && !activeBox && scope === ROOT_SCOPE;
  const barHidden = useBarHidden();
  const sliceBoxId = useBoxSliceStore((s) => s.sliceBoxId);
  const soloAvailable = !activeBox && !!project && !sliceBoxId;

  const openInOsBrowser = () => {
    if (!projectDir) return;
    const sub = folder.replace(/^\/+|\/+$/g, "");
    const path = sub ? `${projectDir.replace(/\/+$/, "")}/${sub}` : projectDir;
    invoke("open_in_file_manager", { path }).catch((e) => console.error("open_in_file_manager", e));
  };

  // OS file drop → copy into the project, prompting on collisions. Confined to a
  // single project (a box scope has no single destination root). The whole
  // container is the drop zone, so a drop outside the files view lands at the
  // project root; inside it, on the browsed folder.
  const importDrop = useImportDrop({
    projectDir,
    enabled: !activeBox,
    destRel: view === "files" ? folder : "",
    // The tree auto-reloads via its fs-watch; refresh git so new untracked files
    // show in the status counts immediately.
    onImported: () => refreshGit(effectiveGitRoot),
  });

  // Refresh THIS scope's slice of the windows store (root/box scope included:
  // projectId null is a real scope holding its own null-project launches).
  useEffect(() => {
    if (active) {
      refresh(projectId ?? undefined);
    }
  }, [active, projectId]);

  useProjectGitFollow(git, { projectId, project, projectDir, view, active, remoteBlocked });

  // The gear dialog belongs to the project it was opened on; a project switch
  // reloads the filters under it, so close it rather than let it re-target.
  useEffect(() => {
    setShowSettings(false);
  }, [localFile, projectDir]);

  const gitActions = useProjectGitActions(git, {
    t, projectId, project, view, activeBox, promptText, confirmAction, chooseOption, showMessage,
  });
  const { gitPendingColor } = gitActions;

  // The header's tags. With a host tag (SSH) on the row, the Git tag goes and
  // the provider tag shortens to the provider's name, so the project name is
  // not the first thing to truncate; the hover card keeps the full set.
  const headerTags = typeTags.some((tag) => tag.key === "ssh")
    ? typeTags
        .filter((tag) => tag.key !== "git")
        .map((tag) => (tag.key === "provider" ? { ...tag, label: providerName(project?.git_provider ?? project?.detected_provider) } : tag))
    : typeTags;

  // The project's settings: the header row's last button (the docked viewer,
  // which has no header row, ends its view strip with it instead).
  const settingsButton = projectId ? (
    <button
      type="button"
      className="side-panel-mobile-btn side-panel-settings-btn"
      onClick={() => setShowSettings(true)}
      title={t("projectFilesView.projectSettingsTitle")}
      aria-label={t("projectFilesView.projectSettingsTitle")}
    >
      <GearIcon />
    </button>
  ) : null;

  // The phone row's tooltip: what the phones reach, and on which machine.
  const mobileTitle =
    (mobileReach.kind === "all"
      ? t("projectFilesView.mobileAccessAllTitle")
      : mobileReach.kind === "some"
        ? t("projectFilesView.mobileAccessSomeTitle", { phones: phoneReachLabel(mobileReach, t) })
        : mobileReach.kind === "none"
          ? t("projectFilesView.mobileAccessNoneTitle")
          : t("projectFilesView.mobileAccessOffTitle"))
    + (mobileHost === "local" ? "" : ` ${t(HOST_REACH_KEY[mobileHost])}`);

  // The header's one ⋯ menu: the switches that used to sit beside the name.
  // Only a project has them (a box and the root scope have no menu).
  const projectMenu = !activeBox && project && projectId ? (
    <ProjectMenu
      projectName={project.name}
      ideProjectId={hostPinned ? undefined : projectId}
      phone={mobileHostConnected && mobileEligible
        ? { title: mobileTitle, busy: mobileAccessBusy, onOpen: setMobilePicker }
        : undefined}
      solo={soloAvailable
        ? {
            on: barHidden.solo,
            onToggle: () => {
              // Hide mode keeps the project in scope, so turning it on from
              // a view of another project switches there first (as the pill does).
              if (!barHidden.solo && useTabsStore.getState().scope !== projectId) {
                void useProjectsStore.getState().setActive(projectId);
              }
              void setBarSolo(!barHidden.solo);
            },
          }
        : undefined}
      remote={project.remote
        ? {
            host: project.remote.host,
            connected: remoteSshState === "connected",
            disconnectTitle: t("projectFilesView.logoutTitle", {
              host: project.remote.host,
              vpn: project.remote.openvpn ? t("projectFilesView.logoutVpnSuffix") : "",
            }),
            onMachines: () => openRemoteMachines(projectId),
            onDisconnect: () => logoutRemote(project),
          }
        : undefined}
      onSettings={() => setShowSettings(true)}
      version={version}
    />
  ) : null;

  // The Files view's actions, at the right end of its one toolbar row (the
  // tree draws the row: breadcrumb and folder total on its left), in the dock
  // as in the Files tab. The search fold and ↻ act on the tree, which is only
  // mounted in this view; the + menu (import, open in the file manager, the
  // Downloads section) acts on the browsed folder. Same chrome as every other
  // toolbar button — see `toolbar-btn`.
  const plusMenuHasRows = importDrop.canImport || (!!projectDir && !hostPinned) || (!activeBox && !!projectDir);
  const filesActions = (
    <>
      <button
        type="button"
        className={`toolbar-btn toolbar-btn--sm toolbar-btn--icon${searchOpen ? " active" : ""}`}
        aria-pressed={searchOpen}
        aria-expanded={searchOpen}
        data-steering-search-toggle
        onClick={() => setSearchOpen((v) => !v)}
        title={searchOpen ? t("fileTree.hideSearch") : t("fileTree.showSearch")}
        aria-label={searchOpen ? t("fileTree.hideSearch") : t("fileTree.showSearch")}
      >
        <SearchIcon />
      </button>
      <button
        type="button"
        className="toolbar-btn toolbar-btn--sm toolbar-btn--icon"
        onClick={() => setRefreshNonce((n) => n + 1)}
        title={t("fileTree.refreshTitle")}
        aria-label={t("common.refresh")}
      >
        <RefreshIcon />
      </button>
      {plusMenuHasRows && (
        <button
          type="button"
          className="toolbar-btn toolbar-btn--sm toolbar-btn--icon"
          aria-haspopup="menu"
          aria-expanded={importMenu !== null}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setImportMenu(importMenu ? null : { x: r.left, y: r.bottom + 2 });
          }}
          title={t("projectFilesView.plusTitle")}
          aria-label={t("projectFilesView.plusTitle")}
        >
          <PlusIcon />
        </button>
      )}
      {importMenu && (
        <ContextMenuPortal
          x={importMenu.x}
          y={importMenu.y}
          onClose={() => setImportMenu(null)}
          keepBelow
        >
          {importDrop.canImport && (
            <>
              <button
                onClick={() => {
                  setImportMenu(null);
                  void importDrop.importViaDialog();
                }}
              >
                {t("projectFilesView.importFiles")}
              </button>
              <button
                onClick={() => {
                  setImportMenu(null);
                  void importDrop.importFolderViaDialog();
                }}
              >
                {t("projectFilesView.importFolder")}
              </button>
            </>
          )}
          {projectDir && !hostPinned && !isServerClient() && (
            <button
              onClick={() => {
                setImportMenu(null);
                openInOsBrowser();
              }}
            >
              {t("projectFilesView.openInFileManagerTitle")}
            </button>
          )}
          {!activeBox && projectDir && (
            <button
              role="menuitemcheckbox"
              aria-checked={showDownloads}
              className="project-menu-check"
              title={t("projectFilesView.showDownloadsTitle")}
              onClick={() => {
                setImportMenu(null);
                setShowDownloads(!showDownloads);
              }}
            >
              <span className="project-menu-check-slot">{showDownloads && <CheckIcon />}</span>
              {t("projectFilesView.showDownloads")}
            </button>
          )}
        </ContextMenuPortal>
      )}
    </>
  );

  const viewButtons = availableSidePanelViews(viewGates);
  // The numbers the strip badges; Archive has none (its count is its own title
  // row's). The same ones go to the edge rail through `stores/sidePanelCounts`.
  const viewCount = (v: View) => {
    switch (v) {
      case "orange": return orangeFiles.length + newLocalFiles.length;
      case "sessions": return sessionRows.length;
      case "jobs": return jobRows.length;
      default: return 0;
    }
  };
  // Hand the rail the panel's last known counts. A reading that has not come
  // back yet is left out (the store keeps the old one), never written as 0.
  const sessionsReading = useHostSessionsStore((s) => (projectId ? s.byProject[projectId] : undefined));
  const divergedKnown = !!project?.remote && syncMap !== undefined;
  const sessionsKnown = !!project?.remote && active && sessionsReading !== undefined;
  const divergedCount = orangeFiles.length + newLocalFiles.length;
  const sessionsCount = sessionRows.length;
  const jobsCount = jobRows.length;
  useEffect(() => {
    if (!scope) return;
    useSidePanelCountsStore.getState().setCounts(scope, {
      diverged: divergedKnown ? divergedCount : undefined,
      sessions: sessionsKnown ? sessionsCount : undefined,
      jobs: jobsKnown ? jobsCount : undefined,
    });
  }, [scope, divergedKnown, divergedCount, sessionsKnown, sessionsCount, jobsKnown, jobsCount]);
  const agentsDecision = useActivityStore((s) => s.attentionByScope[scope] === "decision");

  return (
    <div
      className={`${containerClassName}${importDrop.dropActive ? " drop-active" : ""}${importDrop.dropFlash ? " drop-flash" : ""}`}
      style={containerStyle}
      {...containerProps}
      {...importDrop.handlers}
    >
      {resizeHandle}
      {cover}
      {importDrop.conflictModal}
      {dialogs}
      <div className="side-dock-head">
      {/* Compact (docked subwindow) viewer: only the project-name/status
          header is stripped. The view strip and each view's own toolbar row
          (the Files view's: breadcrumb, search, refresh, + menu) render in
          both modes, the settings button moving to the strip's end, so a
          subwindow file viewer behaves identically to the side panel / Files
          (Project) tab except for that header. */}
      {!compact && (
      <div className="side-panel-header">
        {/* Line 1: the project's mark and name, the ⋯ menu at the right end.
            Line 2: its facts, quietly, as words. Nothing here is a switch: the
            switches are the ⋯ menu's rows (`ProjectMenu`). */}
        <div className="side-panel-head-line">
        {pin}
        {!activeBox && project && (
          <span
            className="side-panel-mark"
            aria-hidden="true"
            style={(() => {
              const tint = primaryCategoryColor(projectCategories(project));
              return tint ? ({ "--mark-color": tint } as React.CSSProperties) : undefined;
            })()}
          >
            {Array.from(project.name.trim())[0]?.toUpperCase() ?? ""}
          </span>
        )}
        <span
          className="side-panel-name"
          onMouseEnter={
            !activeBox && project
              ? (e) => void nameHover.open(
                e.currentTarget,
                leftDockedPanel ? "start" : "center",
              )
              : undefined
          }
          onMouseLeave={!activeBox && project ? () => nameHover.close() : undefined}
          // Right-click: the project pill's own menu, at the pointer.
          onContextMenu={
            !activeBox && project
              ? (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  nameHover.close();
                  usePillMenuRequestStore.getState().open({ projectId: project.id, x: e.clientX, y: e.clientY });
                }
              : undefined
          }
          // The root scope has no project to hover a card for, so what it is
          // rather than what it holds goes in the plain tooltip: the path, and
          // the one sentence saying this folder is the scratch area.
          title={isRootScope ? `${projectDir}\n${t("projectFilesView.rootScopeTitle")}` : undefined}
        >
          {activeBox ? (
            <>
              <HexagonIcon /> {activeBox.name}
            </>
          ) : project ? (
            project.name
          ) : isRootScope ? (
            `✦ ${t("projectFilesView.rootScopeName")}`
          ) : (
            t("projectFilesView.filesFallbackName")
          )}
        </span>
        {isRootScope && <UntestedTag id="projectFilesView.1" />}
        {!activeBox && project && <UntestedTag id="projectFilesView.nameMenu" />}
        {!activeBox && project && (
          <ProjectHoverCard project={project} state={nameHover} showTags={false} />
        )}
        {projectMenu}
        </div>
        {/* The project's type tags (git / provider / SSH / scaffold) as one
            status line: words joined by " · ", each keeping its tag's tooltip,
            click and context menu. With a host (SSH) word the Git word goes
            and the provider shortens (`headerTags`). */}
        {!activeBox && headerTags.length > 0 && (
          <div className="side-panel-status">
            {headerTags.map((tag, i) => {
              // The SSH word carries a right-click menu (connect / manage ·
              // remote machines); the rest stay plain words.
              const isSsh = tag.key === "ssh" && !!project?.remote && !!projectId;
              const onTagClick = tag.onClick;
              return (
                <Fragment key={tag.key}>
                  {i > 0 && <span className="side-panel-status-sep" aria-hidden="true">·</span>}
                  <span
                    className={`side-panel-status-word${onTagClick || isSsh ? " is-actionable" : ""}`}
                    title={
                      isSsh
                        ? `${tag.title}\n${t("projectFilesView.sshTagContextHint")}`
                        : tag.title
                    }
                    role={onTagClick ? "button" : undefined}
                    tabIndex={onTagClick ? 0 : undefined}
                    onClick={onTagClick}
                    onKeyDown={onTagClick ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onTagClick(e);
                      }
                    } : undefined}
                    onContextMenu={
                      isSsh
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setSshTagMenu({ x: e.clientX, y: e.clientY });
                          }
                        : undefined
                    }
                  >
                    {tag.label}
                  </span>
                </Fragment>
              );
            })}
          </div>
        )}
        {mobilePicker && mobileHostConnected && mobileEligible && (
          <MobileAccessPicker
            x={mobilePicker.x}
            y={mobilePicker.y}
            kind="project"
            host={mobileHost}
            enabled={mobileAccessOn}
            devices={mobileDevices}
            onApply={applyMobileAccess}
            onClose={() => setMobilePicker(null)}
          />
        )}
        {mobileAccessError && <ErrorNote className="side-panel-mobile-access-error" role="alert" error={mobileAccessError} />}
        {showAgentPrivacy && project && (
          <AgentPrivacyDialog project={project} onClose={() => setShowAgentPrivacy(false)} />
        )}
        {scaffoldTagMenu && projectId && (
          <ScaffoldTagPopover
            projectId={projectId}
            x={scaffoldTagMenu.x}
            y={scaffoldTagMenu.y}
            onClose={() => setScaffoldTagMenu(null)}
            onRepaired={() => setScaffoldProbe((n) => n + 1)}
          />
        )}
        {sshTagMenu && projectId && (
          <ContextMenuPortal
            x={sshTagMenu.x}
            y={sshTagMenu.y}
            onClose={() => setSshTagMenu(null)}
          >
              <div className="context-menu-group">
                <div className="context-menu-group-label">
                  {project?.remote?.host ?? t("projectFilesView.remoteFallback")}
                </div>
                {/* One unified hub: connect/manage every host (primary + workers)
                    and add a machine, all from "Remote machines…". */}
                <button
                  className="untested"
                  onClick={() => {
                    openRemoteMachines(projectId);
                    setSshTagMenu(null);
                  }}
                >
                  {t("projectFilesView.remoteMachinesEllipsis")}
                  <UntestedTag id="projectFilesView.2" />
                </button>
              </div>
          </ContextMenuPortal>
        )}
      </div>
      )}
      </div>

      {/* The remote connection, one row in every view: its state in words, the
          Remote/Local switch, the run-host picker and, while not connected,
          Connect. The compact (docked subwindow) viewer has no header, but a
          remote project still needs the switch there, so it gets the same
          strip; not on a host-pinned project, which has no switch to show. */}
      {!activeBox && project?.remote && projectId && (!compact || !hostPinned) && (
        <ConnectionStrip projectId={projectId} project={project} source={source} setSource={setSource} hostPinned={hostPinned} />
      )}

      {/* Row 1: every view the panel can switch to, one tab each — the same
          glyph, label and order as the edge rail (`sidePanelViews`). Views a
          scope doesn't have (± and Sessions off a remote project, Jobs off a
          SLURM host, …) are simply absent. A count rides as a suffix badge:
          the diverged files (which includes NEW local-only files — a file the
          host has never seen is invisible in the remote tree, so this count is
          where its existence first shows up), the live tmux sessions, the
          queued jobs. */}
      {/* The strip's container: on a narrow panel (a container query in
          files-panel.css) the tabs drop to their glyph, the active one keeping
          its label. A view's actions are not here: each view has at most one
          toolbar row of its own (the Files view's is the tree's breadcrumb
          row, `filesActions` at its end). */}
      {!railViewSwitcher && <div className="side-panel-toolbars">
      <div className="side-panel-toolbar side-panel-views">
        {viewButtons.map(({ view: v, labelKey, group, Icon }, i) => {
          const count = viewCount(v);
          const badge = sidePanelBadgeOf(v, {
            counts: { diverged: count, sessions: count, jobs: count },
            gitFlag: gitPendingColor,
            agentsDecision,
          });
          const baseTitle =
            v === "orange"
              ? t("projectFilesView.divergedFilesTitle", { count })
              : v === "sessions"
                ? t("projectFilesView.persistentSessionsTitle", { count })
                : v === "archive"
                  ? t("tabArchive.viewTitle", { count: archivedTabs.length })
                  : v === "jobs"
                    ? t("projectFilesView.slurmJobsTitle", { count })
                    : t(labelKey);
          const title = v === "git" || v === "agents" ? withBadgeWord(baseTitle, badge, t) : baseTitle;
          return (
            <Fragment key={v}>
              {i > 0 && viewButtons[i - 1].group !== group && (
                <span className="sp-strip-gap" role="separator" aria-orientation="vertical" />
              )}
              <button
                className={`toolbar-btn toolbar-btn--sm toolbar-btn--tab${view === v ? " active" : ""}${badge?.kind === "dot" ? " toolbar-btn--flagged" : ""}`}
                aria-pressed={view === v}
                data-view={v}
                data-view-group={group}
                onClick={() => setView(v)}
                title={title}
                aria-label={title}
              >
                <Icon />
                <span className="toolbar-btn-label">{t(labelKey)}</span>
                <SideViewKey n={i} />
                {badge?.kind === "count" && <span className="side-panel-orange-count">{badge.value}</span>}
                {badge?.kind === "dot" && (
                  <span
                    className="toolbar-btn-flag"
                    style={{ backgroundColor: badge.color }}
                    aria-hidden="true"
                  />
                )}
              </button>
            </Fragment>
          );
        })}
        {/* The compact (docked) viewer has no header row: the project's
            settings ride at the end of the view strip there instead. */}
        {compact && settingsButton}
      </div>
      </div>}

      {/* The workspace clock. A workspace expiry does not merely delete "some
          data" — for a project whose root lives in one it deletes the host tree,
          repo included. So the warning is raised wherever the user is (every
          view, not just Jobs), states the two actions that answer it, and is
          dismissible only until the number changes. */}
      {/* It floats over the view's top edge: a poll's new number must not move
          the rows (or the text) of whichever view is open. */}
      <FloatingBanners align="stretch">
      {warnExpiry && projectWs && (
        <WorkspaceExpiryBanner key="expiry" jobs={jobs} projectWs={projectWs} setView={setView} />
      )}
      </FloatingBanners>

      {view === "git" && (
        <GitView
          git={git}
          actions={gitActions}
          projectId={projectId}
          project={project}
          projectDir={projectDir}
          source={source}
          active={active}
          activeBox={activeBox}
          hostPinned={hostPinned}
          remoteBlocked={remoteBlocked}
        />
      )}

      {view === "orange" && (
        <DivergedView diverged={diverged} projectId={projectId} project={project} remoteBlocked={remoteBlocked} />
      )}

      {view === "sessions" && (
        <SessionsView sessions={sessions} sessionRows={sessionRows} remoteBlocked={remoteBlocked} />
      )}
      {sessionTooltip && (
        <SessionStatsCard sessions={sessions} sessionTooltip={sessionTooltip} sessionRows={sessionRows} />
      )}

      {view === "jobs" && <JobsView jobs={jobs} project={project} remoteBlocked={remoteBlocked} />}
      {view === "files" && (
        <ProjectFilesPane
          scope={scope}
          project={project}
          projectDir={projectDir}
          folder={folder}
          onFolderChange={onFolderChange}
          active={active}
          source={source}
          hiddenEndings={filters.hiddenEndings}
          hiddenPaths={filters.hiddenPaths}
          shownPaths={filters.shownPaths}
          scanExcluded={filters.scanExcluded}
          onToggleScanExcluded={filters.toggleScanExcluded}
          separateScaffold={filters.separateScaffold}
          separateGitignored={filters.separateGitignored}
          sortKey={sortKey}
          descending={descending}
          onSortChange={(key, desc) => {
            setSortKey(key);
            setDescending(desc);
          }}
          showDownloads={showDownloads}
          onCloseDownloads={() => setShowDownloads(false)}
          // The host's frame footer belongs to the panel; the files view places
          // it under the tree, every other view renders it at the bottom. The
          // hidden-subwindows bar rides above it, at the panel's foot.
          frameFooter={<>{hidden}{footer}</>}
          // Right-click → "Open in a new tab": the same file view, on that
          // folder, as a Files (Project) tab in this project's scope.
          onOpenFolderTab={onOpenFolderTab}
          // A closed panel keeps no tree mounted (and so no fs-watch).
          mountTree={mountTree}
          compact={compact}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
          refreshNonce={refreshNonce}
          toolbarActions={filesActions}
          takeReveals={takeReveals}
        />
      )}
      {view === "remarks" && projectId && (
        <RemarksPane projectId={projectId} projectDir={projectDir} visible={active} />
      )}

      {view === "todo" && <DevTodoView active={active} />}

      {view === "agents" && <AgentSchedulesView scope={scope} active={active} />}

      {view === "archive" && (
        <div className="side-panel-scroll side-panel-orange" style={{ flex: 1, overflowY: "auto" }}>
          <TabArchiveList scope={scope} />
        </div>
      )}

      {view === "clis" && <CliOverviewView active={active} />}

      {view === "windows" && (
        <AppsView scopedWindows={scopedWindows} workspaceCaps={workspaceCaps} closeApp={closeApp} />
      )}
      {view !== "files" && <>{hidden}{footer}</>}
      {showSettings && project && localFile && (
        <ProjectFilesSettingsDialog
          localFile={localFile}
          project={project}
          filters={filters}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
