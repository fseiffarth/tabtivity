import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { invokeTrusted } from "../../lib/execTrust";
import { gitWorktreeArgs, type GitWorktreeSelection } from "../../lib/gitWorktree";
import { GitHistory } from "./GitHistory";
import { GitChangeGroup } from "./GitChangeTree";
import { GitPushProposals } from "../agents/GitPushMcp";
import {
  FileSourceSwitch,
  ProjectFilesPane,
  useBoxRoots,
  useRemoteBlocked,
} from "./ProjectFilesPane";
import { RunHostPicker } from "../tabs/TabLocalityBadges";
import { ProjectFilesSettingsDialog, useProjectFileFilters } from "./ProjectFilesSettings";
import { useImportDrop } from "./importDrop";
import { logoutRemote, useProjectsStore } from "../../stores/projects";
import { usePillMenuRequestStore } from "../../stores/pillMenuRequest";
import { GIT_STATE_COLOR } from "../../lib/theme/gitColors";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import {
  useSyncStore,
  amberPaths,
  localNewPaths,
  pushFailure,
  type SyncResolveOutcome,
} from "../../stores/remote/sync";
import {
  deleteSideOf,
  mtimeDivergenceCue,
  splitByDeleteSide,
  splitByNewerSide,
  withoutChangedOnBoth,
  bothChangedPaths,
} from "../../lib/remote/divergedRows";
import { confirmSyncTransfer } from "../../stores/remote/syncConfirm";
import { openLinkedFile, viewerForPath } from "../embed/fileViewer/openLinked";
import { useWindowsStore } from "../../stores/windows";
import { rowStaysVisible, useWorkspaceCaps } from "../../lib/workspaceCaps";
import { IS_LINUX } from "../../lib/platform";
import { useGitDirtyStore, gitDirtyState, GIT_WATCH_COALESCE_MS, type GitDirtyState } from "../../stores/gitDirty";
import { coalescedRun, type CoalescedRun } from "../../lib/coalescedRun";
import { usePoll, type PollRun } from "../../lib/usePoll";
import { SyncHandoffButton } from "../embed/SyncHandoffButton";
import { collectHandoffFiles } from "../../lib/viewers/syncHandoffCollect";
import { resolveLocalMirror, type FilesPanelView, type GitReleasePreview, type ProjectEntry } from "../../types";
import type { TreeSortKey } from "./useFileTreeRows";
import {
  readGitBarSnapshot,
  writeGitBarSnapshot,
  type GitStatus,
  type GitBranchDestination,
} from "../../lib/projects/fileViewSnapshots";
import { basename, dirname } from "../../lib/paths";
import { readDownloadsShown, writeDownloadsShown, type DownloadsHost } from "../../lib/projects/downloadsShown";
import { projectTypeTags, providerName } from "../projects/projectTypeTags";
import { ScaffoldTagPopover } from "./ScaffoldTagPopover";
import { AgentPrivacyDialog } from "../projects/AgentPrivacyDialog";
import { PublishWindow } from "../projects/PublishWindow";
import { ProjectHoverCard, useProjectHoverCard } from "../projects/ProjectHoverCard";
import { IdeHeaderButton } from "../projects/IdeMenuItems";
import { useRemoteMachinesStore } from "../../stores/remote/remoteMachines";
import { UntestedTag } from "../common/UntestedTag";
import { FloatingBanners } from "../common/FloatingBanners";
import { SyncHostOnlyFiles } from "./SyncHostOnlyFiles";
import { AgentSchedulesView } from "../agents/AgentSchedulesView";
import { CliOverviewView } from "../agents/CliOverviewView";
import { useDialogs } from "../common/PromptDialogs";
import { ensureMobileSessions } from "../mobile/mobileSessionGate";
import { ROOT_SCOPE, useTabsStore, type TabEntry } from "../../stores/tabs";
import { persistentSessionOf } from "../../lib/remote/closeRemoteTab";
import { hostAgentTabSpec, reopenClosedHostSession } from "../../lib/remote/hostSessionTab";
import { sessionKindFromName, type TmuxSessionKind } from "../../lib/terminal/tmuxSession";
import { useRemoteStatusStore, sshOf } from "../../stores/remote/remoteStatus";
import {
  sessionHostsOf,
  useHostSessions,
  useHostSessionsStore,
  useShowAllSessions,
  type SessionRow,
} from "../../stores/remote/hostSessions";
import { useMobileHostStatus } from "../../stores/mobileHostStatus";
import {
  slurmAvailable,
  slurmQueue,
  slurmCancel,
  slurmJobOut,
  openLogTab,
  SLURM_STATE_CODE,
  type SlurmJob,
} from "../../lib/remote/hpc/slurm";
import { useHpcJobsStore } from "../../stores/remote/hpc/hpcJobs";
import { useSettingsStore } from "../../stores/settings";
import {
  wsAvailable,
  wsList,
  wsExtend,
  sameWorkspace,
  wsAnchor,
  wsTargetForProject,
  setProjectHpc,
  pullLogs,
  moveProjectRoot,
  projectPathIn,
  findProjectWorkspace,
  shouldWarnExpiry,
  remainingLabel,
  expiryTone,
  type HpcWorkspace,
} from "../../lib/remote/hpc/hpcWorkspace";
import { useT, type TranslationKey } from "../../lib/i18n";
import { useExperimental } from "../../lib/experimental";
import { useProjectRemarksStore } from "../../stores/projectRemarks";
import { RemarksPane } from "./RemarksPane";
import { DevTodoView, useDevTodoAvailable } from "./DevTodoView";
import { availableSidePanelViews, sidePanelViewAvailable, type SidePanelViewGates } from "./sidePanelViews";
import { SideViewKey } from "./SideViewKey";
import { ArrowDownIcon, ArrowsHorizontalIcon, ArrowUpIcon, ArrowUpRightIcon, CheckIcon, CloseIcon, DotIcon, GearIcon, HexagonIcon, InboxIcon, RefreshIcon, RingIcon, SearchIcon, TagIcon, TrashIcon, WindowIcon } from "../common/icons/Icon";
import { ArrowLeftIcon, EyeIcon, MinusIcon, PlusIcon } from "../common/icons/Icon";
import { ErrorNote } from "../common/ErrorNote";
import { MOBILE_ACCESS_KEY, MOBILE_DEVICES_KEY, MOBILE_HOST_KEY } from "../../lib/brand";
import { MobileAccessPicker, HOST_REACH_KEY, phoneReachHost, phoneReachLabel } from "../mobile/MobileAccessPicker";
import { isHostPinned } from "../../lib/projectTabHost";
import { setBarSolo, useBarHidden } from "../../lib/projects/barHidden";
import { useBoxSliceStore } from "../../stores/boxSlice";
import { phoneReach, usePairedPhones } from "../mobile/usePairedPhones";
import { tmuxSessionRest } from "../../lib/brandMigration";
import { usePaneSleepHold } from "../../lib/sleepWhenHidden";
import { useTabArchive } from "../../stores/tabArchive";
import { TabArchiveList } from "../tabs/TabArchiveList";

/** How long the pointer must rest on a session row before its stats card opens
 *  (TODO #85) — same value and rationale as `FileTree`'s `TOOLTIP_DWELL_MS`:
 *  long enough that a mouse merely passing over the list never triggers it. */
const TOOLTIP_DWELL_MS = 400;
/** Git view re-read cadence: nothing watches the repo while that view shows. */
const GIT_VIEW_POLL_MS = 5_000;

/** The Git button's flag colour for a pill-dot level; `undefined` for a level
 *  that says nothing about the counts (no reading, an errored or broken one). */
function dotFlagColor(level: GitDirtyState | undefined): string | null | undefined {
  switch (level) {
    case "dirty":
      return GIT_STATE_COLOR.modified;
    case "staged":
      return GIT_STATE_COLOR.staged;
    case "unpushed":
      return GIT_STATE_COLOR.unpushed;
    case "clean":
      return null;
    default:
      return undefined;
  }
}

/** Whether an `fs-change` payload (the watched folder, as `FileTree` asked
 *  for it) lies in `dir`. A payload that is not a string is not filtered. */
function fsChangeIsUnder(payload: unknown, dir: string): boolean {
  if (typeof payload !== "string") return true;
  if (payload === dir) return true;
  const base = dir.replace(/[/\\]+$/, "");
  return payload.startsWith(`${base}/`) || payload.startsWith(`${base}\\`);
}

/** Glyph for the header's hide-mode switch: a row of three pills, the middle
 *  one (this project) solid. While hide mode is on the two others are drawn
 *  dashed — still open, just off the All projects row. Inherits `currentColor`. */
function HideOthersIcon({ on }: { on: boolean }) {
  const side = on ? { strokeDasharray: "1.4 1.3", opacity: 0.75 } : {};
  return (
    <svg
      className="side-panel-mobile-btn-icon"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="0.9" y="5.6" width="3.6" height="4.8" rx="1.2" stroke="currentColor" strokeWidth="1.2" {...side} />
      <rect x="5.6" y="4.9" width="4.8" height="6.2" rx="1.4" fill="currentColor" />
      <rect x="11.5" y="5.6" width="3.6" height="4.8" rx="1.2" stroke="currentColor" strokeWidth="1.2" {...side} />
    </svg>
  );
}

/** Phone glyph for the header's Mobile access button — the same silhouette as
 *  the header `MobileIndicator`'s icon, so the machine-wide host lamp and this
 *  per-project switch read as one feature. Off draws a slash through it: the
 *  button is a plain icon, and a dimmed tint alone would be a state you have to
 *  compare against something to read. Inherits `currentColor`. */
function MobileAccessIcon({ on }: { on: boolean }) {
  return (
    <svg
      className="side-panel-mobile-btn-icon"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="4.1" y="1.5" width="7.8" height="13" rx="1.6" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6.7 3.6H9.3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="8" cy="12.3" r="0.7" fill="currentColor" />
      {on ? (
        <circle cx="12.6" cy="3.4" r="2.25" fill="currentColor" />
      ) : (
        <path d="M2.6 14.2L13.4 1.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      )}
    </svg>
  );
}

/** The row's own name button shows a short, stable label rather than the raw
 *  `tabtivity-<uuid>` — meaningless to read at a glance and mostly there to keep
 *  the name unique. The full id lives in the session-stats popup instead
 *  (`SessionStatsMenu` below), alongside the rest of the row's detail. A
 *  hand-started/foreign session's name is usually short and meaningful
 *  (`train`), so it's shown as-is. */
function sessionDisplayName(
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
  name: string,
): string {
  return tmuxSessionRest(name) !== null ? t("projectFilesView.sessionLabel") : name;
}

/** The Sessions view's per-machine session-type sub-heading (TODO #85): one label
 *  per {@link TmuxSessionKind} bucket. `other` groups foreign/legacy/renamed
 *  sessions the name cannot attribute to an agent or a shell. */
const SESSION_KIND_LABEL: Record<TmuxSessionKind, TranslationKey> = {
  agent: "projectFilesView.sessionKindAgents",
  shell: "projectFilesView.sessionKindShells",
  other: "projectFilesView.sessionKindOther",
};

/** Absolute local-time readout for a host-clock epoch timestamp, for the
 *  session-stats popup (the row itself only ever shows relative age). */
function absoluteTime(epochSecs: number): string {
  return new Date(epochSecs * 1000).toLocaleString();
}

/** "How long has this session existed" / "how long has it sat idle", as a
 *  compact duration (not the `relativeAge` "N ago" phrasing, which reads
 *  wrong as a label next to "Uptime"/"Idle for"). */
function relativeDuration(epochSecs: number): string {
  const secs = Math.max(0, Math.floor(Date.now() / 1000) - epochSecs);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

/** Anchor for the per-row session-stats hover card (TODO #85) — the same
 *  dwell-triggered tooltip pattern `FileTree` uses for a file/folder row
 *  (`handleEntryMouseEnter`/`.file-tooltip`), applied to a session row. Carries
 *  only the (host, name) identity, not a snapshot of the session — the card
 *  looks the live row up from `sessionRows` on every render, so its stats keep
 *  advancing with the Sessions view's shared poll (`HOST_SESSIONS_POLL_MS`) while it's open, rather than
 *  freezing at whatever "working"/uptime the session had when the dwell fired. */
interface SessionTooltip {
  rect: DOMRect;
  hostId: string;
  name: string;
}


type View = FilesPanelView;

// A single shared empty array for scopes with no registered tabs. Must be a
// stable reference — a Zustand selector that returned a fresh `[]` here would
// make `useSyncExternalStore` see a new snapshot every render and loop forever.
const EMPTY_SCOPE_TABS: TabEntry[] = [];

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
  hidden?: React.ReactNode;
  /** Panel-only: drawn over the whole viewer, which stays mounted under it
   *  (the Reader's chat beside Diffs or Data, `ReaderSideChat`). */
  cover?: React.ReactNode;
  /** Panel-only bottom frame chrome, rendered outside the scrollable viewer. */
  footer?: React.ReactNode;
  /** The side panel's views are switched on its activity rail: a heading
   *  with the view's name and actions takes the place of the view strip. */
  railViewSwitcher?: boolean;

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

export function ProjectFilesView({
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

  // Seeded from the last snapshot of this repo so a reveal (the whole view is
  // unmounted by the `panelsHidden` toggle) shows the action bar populated on
  // the first frame instead of an empty one that fills in a `git status` later.
  // Keyed by `projectDir`, which is what `effectiveGitRoot` is until nested-repo
  // detection says otherwise — and that detection refreshes the bar itself.
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(
    () => readGitBarSnapshot(projectDir)?.status ?? null,
  );
  const [unpushedCommits, setUnpushedCommits] = useState<string[]>(
    () => readGitBarSnapshot(projectDir)?.unpushed ?? [],
  );
  const [publishContext, setPublishContext] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [receipt, setReceipt] = useState<{ context: string; text: string } | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  // An open commit box (its message may be the user's own text) or a git verb
  // in flight keeps a sleepable Files (Project) pane awake: a sleeping pane is
  // unmounted, which would drop both (performance plan §5.3). No-op outside a
  // pane (the side panel).
  const [gitWorktree, setGitWorktree] = useState<{ root: string; selection: GitWorktreeSelection | null } | null>(null);
  // Bumped by the Pull button: GitHistory owns the pull preview it opens.
  const [pullRequest, setPullRequest] = useState(0);
  const [gitRecovery, setGitRecovery] = useState<string | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  // Why the last `git status` read failed (no git, a refused or damaged repo):
  // the bar hides without a reading, and this says why in its place.
  const [gitReadError, setGitReadError] = useState<string | null>(null);
  // Why a take-a-side in the diverged view did not transfer: the backend's
  // refusal used to reach only the console, so the click read as doing nothing.
  const [orangeError, setOrangeError] = useState<string | null>(null);
  const noteResolveFailures = (...outcomes: SyncResolveOutcome[]) => {
    const failed = outcomes.reduce((n, o) => n + o.failed, 0);
    const first = outcomes.find((o) => o.firstError)?.firstError ?? "";
    if (failed > 0) setOrangeError(t("projectFilesView.resolveFailed", { count: failed, error: first }));
  };
  // Whether the project is missing scaffold files — drives the "no scaffold"
  // type tag shown beside its name, mirroring ProjectPill's hover tags.
  const [scaffoldMissing, setScaffoldMissing] = useState(false);
  // The "no scaffold" tag's popover (missing defaults + Repair), anchored under the tag.
  const [scaffoldTagMenu, setScaffoldTagMenu] = useState<{ x: number; y: number } | null>(null);
  // The "local only" tag opens the project's Agent privacy switch.
  const [showAgentPrivacy, setShowAgentPrivacy] = useState(false);
  const [scaffoldProbe, setScaffoldProbe] = useState(0);
  // Nested-repo detection: when the browsed folder lives in a git repo distinct
  // from the project's own repo, `nestedRoot` holds that repo's root and the git
  // section re-roots at it. `preferProjectRepo` is the manual toggle override
  // back to the project repo.
  const [nestedRoot, setNestedRoot] = useState<string | null>(null);
  const [preferProjectRepo, setPreferProjectRepo] = useState(false);
  const commitRef = useRef<HTMLTextAreaElement>(null);
  const barScheduler = useRef<CoalescedRun | null>(null);

  const localFile = project?.local_file;
  // Remote git/endings probes dispatch over SSH/SFTP via SYNCHRONOUS Tauri
  // commands (run on the main thread). Calling them while the pool is down blocks
  // on the dead session and freezes the window, so suppress them until the remote
  // project is connected. Local projects are never blocked.
  const { remoteSshState, remoteBlocked } = useRemoteBlocked(projectId, !!project?.remote);
  // Which endings/paths the tree hides, from the project's own project.json —
  // shared with the side panel, so both views hide the same files.
  const filters = useProjectFileFilters({ localFile, projectDir, remoteBlocked, scanEndings: showSettings });

  const runRefreshGit = async (dir: string): Promise<void> => {
    const context = gitContextKey;
    const worktreeArgs = gitWorktreeArgs(selectedGitWorktree);
    let readError: string | null = null;
    const wantExchange = view === "git";
    const readUnpushed = () =>
      invoke<string[]>("git_unpushed_commits", { projectDir: dir, ...worktreeArgs }).catch(() => null);
    // Outside the Git view the status carries no branch exchange, so the
    // unpushed list is always needed: ask for both at once instead of one
    // after the other (every project switch waits on this pair for its bar).
    const unpushedEarly = wantExchange ? null : readUnpushed();
    const status = await invoke<GitStatus>("git_status", {
      projectDir: dir, ...worktreeArgs, branchExchange: wantExchange,
    }).catch((e: unknown) => {
      readError = String(e);
      return null;
    });
    const branch = status?.branch_exchange;
    // The previous binary still serves the bar while a backend rebuild is pending.
    const unpushed = branch ? null : await (unpushedEarly ?? readUnpushed());
    if (context !== gitContextKeyRef.current) return;
    setGitStatus(status);
    setGitReadError(readError);
    if (unpushed) setUnpushedCommits(unpushed);
    if (!selectedGitWorktree && (branch || unpushed)) {
      writeGitBarSnapshot(dir, { status, unpushed: unpushed ?? [] });
    }
    // Nested repositories and worktrees have their own counts.
    if (active && projectId && status && !onNestedRepo && !selectedGitWorktree) {
      const count = branch?.state === "branch"
        ? branch.ahead ?? Math.max(0, ...branch.destinations.map((dest) => dest.ahead))
        : unpushed?.length ?? 0;
      const level = gitDirtyState(status, count);
      if ((branch && branch.state !== "error") || unpushed || level !== "clean") {
        useGitDirtyStore.getState().set(projectId, level);
      }
    }
  };

  // Debounced entry point (Eff #9): bursts of git-affecting actions (add →
  // commit → push, or rapid fs changes) coalesce into a single refresh instead
  // of spawning a fresh trio of subprocesses per call.
  const refreshGit = (dir: string) => {
    if (dir === effectiveGitRoot && gitContextKey === gitContextKeyRef.current) barScheduler.current?.request();
  };

  // Detect a nested git repo: if the folder currently browsed in the file tree
  // lives inside a git repo distinct from the project's own repo, re-root the
  // git section at it (auto-switch). Local projects only — the backend returns
  // null for remote ones, so `nestedRoot` stays null and behavior is unchanged.
  useEffect(() => {
    // At the project's own root the browsed folder IS the project folder: both
    // lookups would return the same repo, so there is nothing nested to find.
    if (!projectDir || project?.remote || !folder) {
      setNestedRoot(null);
      return;
    }
    // A hidden view keeps what it knew and asks again when shown.
    if (!active) return;
    let cancelled = false;
    void Promise.all([
      invoke<string | null>("git_repo_root", { projectDir, relPath: "" }).catch(() => null),
      invoke<string | null>("git_repo_root", { projectDir, relPath: folder }).catch(() => null),
    ]).then(([projRoot, folderRoot]) => {
      if (cancelled) return;
      const norm = (p: string | null) => (p ? p.replace(/[/\\]+$/, "") : null);
      const pr = norm(projRoot);
      const fr = norm(folderRoot);
      setNestedRoot(fr && fr !== pr ? fr : null);
    });
    return () => {
      cancelled = true;
    };
  }, [projectDir, folder, project?.remote, active]);

  // Default to auto-switch: reset the manual override on a project switch or
  // whenever we leave the nested repo, so entering one always shows it first.
  useEffect(() => {
    setPreferProjectRepo(false);
  }, [projectId]);
  useEffect(() => {
    if (!nestedRoot) setPreferProjectRepo(false);
  }, [nestedRoot]);

  // The repo root the whole git section (status, commit, push, history) operates
  // on: the nested repo when detected and not overridden, else the project repo.
  const effectiveGitRoot = nestedRoot && !preferProjectRepo ? nestedRoot : projectDir;
  const onNestedRepo = !!nestedRoot && effectiveGitRoot !== projectDir;
  const selectedGitWorktree = view === "git" && gitWorktree?.root === effectiveGitRoot ? gitWorktree.selection : null;
  const gitContextKey = JSON.stringify([effectiveGitRoot, selectedGitWorktree?.site ?? "host", selectedGitWorktree?.path ?? ""]);
  const gitContextKeyRef = useRef(gitContextKey);
  gitContextKeyRef.current = gitContextKey;
  const currentBarRead = useRef(runRefreshGit);
  currentBarRead.current = runRefreshGit;
  useEffect(() => {
    if (!active || !effectiveGitRoot || remoteBlocked) return;
    const scheduler = coalescedRun(() => currentBarRead.current(effectiveGitRoot), 120);
    barScheduler.current = scheduler;
    return () => { scheduler.cancel(); barScheduler.current = null; };
  }, [active, effectiveGitRoot, gitContextKey, remoteBlocked]);
  const commitMsg = drafts[gitContextKey] ?? null;
  const setCommitMsg = (msg: string | null) => setDrafts((previous) => {
    const next = { ...previous };
    if (msg === null) delete next[gitContextKey];
    else next[gitContextKey] = msg;
    return next;
  });
  const setGitReceipt = (text: string) => setReceipt({ context: gitContextKey, text });
  usePaneSleepHold(commitMsg !== null || gitBusy);
  const onGitWorktreeChanged = useCallback((selection: GitWorktreeSelection | null) => {
    setGitWorktree({ root: effectiveGitRoot, selection });
  }, [effectiveGitRoot]);
  const previousGitContext = useRef(gitContextKey);
  useEffect(() => {
    if (previousGitContext.current === gitContextKey) return;
    previousGitContext.current = gitContextKey;
    setGitError(null);
    setGitReadError(null);
    setGitRecovery(null);
    setGitStatus(null);
    setUnpushedCommits([]);
  }, [gitContextKey]);

  // Diverged (amber/orange) files for a remote project, from the cached sync
  // status — backs the toolbar count badge and the "Orange" list view. These are
  // exactly the files auto-sync refuses to touch (both sides changed), so they
  // need a human to pick a side.
  const syncMap = useSyncStore((s) => (projectId ? s.byProject[projectId] : undefined));
  const orangeFiles = useMemo(() => amberPaths(syncMap), [syncMap]);
  // The bulk take-a-side bar's files. "Exclude changed on both" (default on)
  // leaves out every file both sides edited, so a "…for all" never throws away
  // one side's edits of a true conflict; those are resolved row by row.
  const [excludeBothChanged, setExcludeBothChanged] = useState(true);
  const bulkFiles = useMemo(
    () => (excludeBothChanged ? withoutChangedOnBoth(syncMap, orangeFiles) : orangeFiles),
    [excludeBothChanged, syncMap, orangeFiles],
  );
  const newerSplit = useMemo(() => splitByNewerSide(syncMap, bulkFiles), [syncMap, bulkFiles]);
  // "Take the newer copy automatically" (`services::sync_take_newer`): the auto-sync
  // engine resolves a file both sides changed by the newer mtime, backing up the
  // other. Read whenever the orange view shows, so two surfaces agree.
  const takeNewer = useSyncStore((s) => (projectId ? s.takeNewerByProject[projectId] : undefined));
  const anyAutoSync = useMemo(() => Object.values(syncMap ?? {}).some((e) => e.auto), [syncMap]);
  useEffect(() => {
    if (!projectId || !active || view !== "orange") return;
    useSyncStore
      .getState()
      .loadTakeNewer(projectId)
      .catch(() => {});
  }, [projectId, active, view]);
  const deleteSplit = useMemo(() => splitByDeleteSide(syncMap, orangeFiles), [syncMap, orangeFiles]);
  // The true conflicts (both sides changed since the last sync), for "Hand to an agent".
  const conflictFiles = useMemo(() => bothChangedPaths(syncMap, orangeFiles), [syncMap, orangeFiles]);
  // NEW local-only files (never synced — the host has no copy). A separate list
  // from the amber one on purpose: these have nothing to merge and no remote
  // side to take, so their whole vocabulary is "upload" or "leave local".
  const newLocalFiles = useMemo(() => localNewPaths(syncMap), [syncMap]);
  // The local mirror root, to open an amber file's mirror copy for inspection.
  const mirrorRoot = resolveLocalMirror(project) ?? (projectDir ? `${projectDir}/mirror` : null);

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
  const sessionHosts = useMemo(() => sessionHostsOf(project), [project]);
  const sessionRows = useHostSessions(projectId, active && !!project?.remote);
  // The scope's archived tabs (`stores/tabArchive`): the Archive view's count.
  const archivedTabs = useTabArchive(scope, active);
  // The Sessions list is scoped to THIS project by default (the backend filters
  // by session name, falling back to the session's working directory for the
  // pre-scoping and hand-started ones a name cannot attribute). This is the
  // escape hatch: a host's full listing, so a session running outside any
  // project tree — an orphaned run whose tab is long gone — is still reachable
  // to attach to or kill. Shared like the list itself: it changes what the
  // backend returns, so two viewers of one project must not hold two answers.
  const [showAllSessions, setShowAllSessions] = useShowAllSessions(projectId);

  // Per-row session-stats hover card (TODO #85): the exact dwell-tooltip
  // mechanism `FileTree` uses for a file/folder row — open on a genuine pause,
  // not mere mouse-in (a bare `onMouseEnter` measurement would reflow on every
  // pass over the list), close immediately on leave.
  const [sessionTooltip, setSessionTooltip] = useState<SessionTooltip | null>(null);
  const sessionTooltipRef = useRef<HTMLDivElement | null>(null);
  const sessionTooltipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancelSessionTooltipTimer() {
    if (sessionTooltipTimer.current !== null) {
      clearTimeout(sessionTooltipTimer.current);
      sessionTooltipTimer.current = null;
    }
  }
  useEffect(() => () => cancelSessionTooltipTimer(), []);
  function handleSessionRowMouseEnter(e: React.MouseEvent<HTMLDivElement>, hostId: string, name: string) {
    const row = e.currentTarget;
    cancelSessionTooltipTimer();
    sessionTooltipTimer.current = setTimeout(() => {
      sessionTooltipTimer.current = null;
      setSessionTooltip({ rect: row.getBoundingClientRect(), hostId, name });
    }, TOOLTIP_DWELL_MS);
  }
  function handleSessionRowMouseLeave() {
    cancelSessionTooltipTimer();
    setSessionTooltip(null);
  }
  // Vertical-only overflow correction, same as `FileTree`'s `tooltipShift`: a
  // row near the bottom of a short docked viewer still measures its anchor
  // against the whole app window, so an unclamped `top` could push the card
  // past the window's bottom edge. Horizontal side is picked in the render
  // below (whichever side of the row has more room).
  const [sessionTooltipShift, setSessionTooltipShift] = useState(0);
  useLayoutEffect(() => {
    if (!sessionTooltip) {
      setSessionTooltipShift(0);
      return;
    }
    const el = sessionTooltipRef.current;
    if (!el) {
      setSessionTooltipShift(0);
      return;
    }
    const overflow = sessionTooltip.rect.top + el.offsetHeight - (window.innerHeight - 8);
    setSessionTooltipShift(overflow > 0 ? overflow : 0);
  }, [sessionTooltip]);
  // Closing a session (kill/rename) drops it from `sessionRows`; the card has
  // no session left to look up, so it self-closes rather than showing
  // stale/blank stats.
  useEffect(() => {
    if (!sessionTooltip) return;
    const stillThere = sessionRows.some(
      (r) => r.hostId === sessionTooltip.hostId && r.session.name === sessionTooltip.name,
    );
    if (!stillThere) setSessionTooltip(null);
  }, [sessionRows, sessionTooltip]);

  // Keep the Sessions view grouped in the configured machine order. A fallback
  // group preserves a row if a machine was renamed or removed while its list
  // request was still in flight.
  const sessionGroups = useMemo(() => {
    const groups = new Map<string, { hostId: string; hostLabel: string; rows: SessionRow[] }>();
    for (const host of sessionHosts)
      groups.set(host.id, { hostId: host.id, hostLabel: host.label, rows: [] });
    for (const row of sessionRows) {
      const group = groups.get(row.hostId);
      if (group) group.rows.push(row);
      else groups.set(row.hostId, { hostId: row.hostId, hostLabel: row.hostLabel, rows: [row] });
    }
    // Within each machine, split the sessions by the kind of tab they back
    // (`sessionKindFromName`), in a fixed order so the sub-headings never reshuffle
    // as sessions come and go. An empty bucket is dropped — a header for a type this
    // host is not running would be noise — and `other` (foreign/legacy/renamed
    // sessions) only appears when there is at least one, so an ordinary all-Tabtivity
    // host shows just Agents/Shells.
    return [...groups.values()]
      .filter((group) => group.rows.length > 0)
      .map((group) => {
        const byKind = new Map<TmuxSessionKind, SessionRow[]>();
        for (const row of group.rows) {
          const kind = sessionKindFromName(row.session.name);
          (byKind.get(kind) ?? byKind.set(kind, []).get(kind)!).push(row);
        }
        const kindGroups = (["agent", "shell", "other"] as const)
          .map((kind) => ({ kind, rows: byKind.get(kind) ?? [] }))
          .filter((kg) => kg.rows.length > 0);
        return { ...group, kindGroups };
      });
  }, [sessionHosts, sessionRows]);

  // The (host, session) each open shell tab of this scope owns, so a Sessions row
  // can reveal the tab that runs it instead of opening a second attach.
  // Coalesce to the shared empty array OUTSIDE the selector: a selector that
  // returns a fresh `[]` when this scope has no tabs yields a new snapshot on
  // every render, which makes `useSyncExternalStore` loop forever ("getSnapshot
  // should be cached" → Maximum update depth). Returning the stored array (stable)
  // or `undefined` (stable) from the selector, then defaulting here, is loop-safe.
  const scopeTabs = useTabsStore((s) => s.tabsByScope[scope]) ?? EMPTY_SCOPE_TABS;
  const sessionOwners = useMemo(() => {
    const m = new Map<string, string>(); // `${hostId}\0${name}` → owning tab key
    for (const tab of scopeTabs) {
      const info = persistentSessionOf(scope, tab);
      if (info) m.set(`${info.hostId} ${info.session}`, tab.key);
    }
    return m;
  }, [scopeTabs, scope]);
  // The tab in front, so its session's row reads as the current one.
  const currentTabKey = useTabsStore((s) => (s.scope === scope ? s.activeKey : null));

  // Open a host session in a tab: reveal the owning tab if one exists; bring an
  // agent session back as its agent tab (`lib/remote/hostSessionTab`), so it keeps
  // its Chat view and resume; else add a shell tab on THAT host that ATTACHES to
  // the named session (idempotent; `-D` detaches any other client). The tab
  // carries the name so it reattaches across a restart, and its locality is the
  // row's host. Asking the host takes a round trip, which a second click must
  // not turn into a second tab.
  const openingSessions = useRef(new Set<string>());
  const openSession = async (hostId: string, name: string) => {
    if (!projectId) return;
    const opening = `${hostId} ${name}`;
    const ownerKey = sessionOwners.get(opening);
    if (ownerKey) {
      useTabsStore.getState().setActive(ownerKey);
      return;
    }
    if (openingSessions.current.has(opening) || reopenClosedHostSession(projectId, hostId, name)) return;
    const location = hostId === "primary" ? "remote" : (`host:${hostId}` as const);
    openingSessions.current.add(opening);
    const agentTab = await hostAgentTabSpec(projectId, hostId, name, { cwd: projectDir, location }, t);
    openingSessions.current.delete(opening);
    useTabsStore.getState().addTabToScope(
      projectId,
      agentTab ?? {
        label: tmuxSessionRest(name) !== null ? "session" : name,
        cmd: "",
        args: [],
        cwd: projectDir,
        kind: "shell",
        location,
        tmuxAttach: name,
      },
    );
  };

  // Kill a host session (per-row, confirmed). Drops the row optimistically; the
  // poll reconciles. Unlike a tab close (which merely detaches), a kill terminates
  // the session, so the tab that owns it — now attached to a dead session — is
  // closed too rather than left showing a defunct terminal.
  const killSession = async (hostId: string, name: string) => {
    if (!projectId) return;
    const ok = await confirmAction({
      title: t("projectFilesView.killSessionDialogTitle"),
      body: t("projectFilesView.confirmKillSession", { name }),
      confirmLabel: t("projectFilesView.killSessionAction"),
      danger: true,
    });
    if (!ok) return;
    const ownerKey = sessionOwners.get(`${hostId} ${name}`);
    invoke("remote_tmux_kill", { projectId, hostId, session: name })
      .then(() => {
        // Into the SHARED list, so the panel, the tab and every docked column
        // drop the row together rather than each waiting out its own poll.
        useHostSessionsStore.getState().dropRow(projectId, hostId, name);
        if (ownerKey) useTabsStore.getState().removeTab(ownerKey);
      })
      .catch(() => {});
  };

  // A session is "closed" when no tab of this scope owns it and no client is
  // attached to it — a run whose tab is gone, not one open in another window.
  const isClosedSession = (hostId: string, s: SessionRow["session"]) =>
    !s.attached && !sessionOwners.has(`${hostId} ${s.name}`);

  // Kill every session a machine group lists, or only its closed ones (confirmed
  // once). Exactly the rows shown — this project's, or the whole host's under
  // "All host sessions" — and each kill settles on its own, so one failure
  // leaves only its row behind.
  const killHostSessions = async (
    hostId: string,
    hostLabel: string,
    rows: SessionRow[],
    closedOnly: boolean,
  ) => {
    if (!projectId || rows.length === 0) return;
    const ok = await confirmAction({
      title: t(
        closedOnly
          ? "projectFilesView.killClosedSessionsDialogTitle"
          : "projectFilesView.killAllSessionsDialogTitle",
      ),
      body: t(
        closedOnly
          ? rows.length === 1
            ? "projectFilesView.confirmKillClosedSessionsOne"
            : "projectFilesView.confirmKillClosedSessionsMany"
          : rows.length === 1
            ? "projectFilesView.confirmKillAllSessionsOne"
            : "projectFilesView.confirmKillAllSessionsMany",
        { count: rows.length, host: hostLabel },
      ),
      confirmLabel: t(
        closedOnly ? "projectFilesView.killClosedSessionsAction" : "projectFilesView.killAllSessionsAction",
      ),
      danger: true,
    });
    if (!ok) return;
    await Promise.all(
      rows.map(({ session: s }) => {
        const ownerKey = sessionOwners.get(`${hostId} ${s.name}`);
        return invoke("remote_tmux_kill", { projectId, hostId, session: s.name })
          .then(() => {
            useHostSessionsStore.getState().dropRow(projectId, hostId, s.name);
            if (ownerKey) useTabsStore.getState().removeTab(ownerKey);
          })
          .catch(() => {});
      }),
    );
  };

  // Rename a host session (per-row). The name must be tmux-safe; on success the
  // owning tab's persisted name is updated too, so it reattaches to the renamed
  // session after a restart (the live client stays attached — rename never drops it).
  const renameSession = async (hostId: string, oldName: string) => {
    if (!projectId) return;
    await promptText(
      {
        title: t("projectFilesView.renameSessionDialogTitle"),
        label: t("projectFilesView.renameSessionPrompt"),
        initial: oldName,
        confirmLabel: t("common.rename"),
        unchanged: oldName,
        // The tmux-safe check was an alert that threw the typed name away; as a
        // validator it lands under the field, with the name still in it.
        validate: (next) =>
          /^[A-Za-z0-9_-]+$/.test(next) ? null : t("projectFilesView.sessionNameInvalid"),
      },
      async (next) => {
        await invoke("remote_tmux_rename", {
          projectId,
          hostId,
          session: oldName,
          newName: next,
        });
        const ownerKey = sessionOwners.get(`${hostId} ${oldName}`);
        if (ownerKey) useTabsStore.getState().setTabTmuxName(scope, ownerKey, next);
        useHostSessionsStore.getState().renameRow(projectId, hostId, oldName, next);
      },
    );
  };

  // ── SLURM jobs (HPC) ──────────────────────────────────────────────────────
  // A Jobs view, primary-only to start: whether the primary host has SLURM, and
  // this user's live queue on it. Rides the primary's pooled ControlMaster; polled
  // only while the view is active (like Sessions). A local project with SLURM (a
  // login node) also gets it. The session store carries just-submitted jobs so a
  // Watch can resolve their log path without a fresh scontrol.
  const [jobRows, setJobRows] = useState<SlurmJob[]>([]);
  const sessionJobs = useHpcJobsStore((s) =>
    projectId ? s.byProject[projectId] : undefined,
  );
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
  // The queue, every 7 s while the Jobs view shows and the window is in front.
  const pollJobs = useCallback(async (poll: PollRun) => {
    if (!projectDir) return;
    try {
      const jobs = await slurmQueue(projectDir);
      if (!poll.stopped) setJobRows(jobs);
    } catch {
      if (!poll.stopped) setJobRows([]);
    }
  }, [projectDir]);
  usePoll(pollJobs, 7000, { enabled: active && view === "jobs" && slurmSupported && !!projectDir });

  // Watch a job: open a log tab tailing its stdout. Use the session store's path
  // if we submitted it this session, else resolve via scontrol.
  const watchJob = async (jobId: string, name: string) => {
    if (!projectDir) return;
    try {
      const known = sessionJobs?.find((j) => j.jobId === jobId);
      const outFile =
        known?.outFile ??
        (await slurmJobOut(projectDir, jobId, undefined, project?.hpc?.logs_dir));
      openLogTab({
        scope,
        projectDir,
        outFile,
        jobLabel: `${jobId} ${name}`,
        hostId: "primary",
        isRemote: !!project?.remote,
      });
    } catch (e) {
      void showMessage({
        title: t("projectFilesView.watchJobDialogTitle"),
        body: t("projectFilesView.watchJobResolveFailed", { jobId, error: String(e) }),
        error: true,
      });
    }
  };

  // ── HPC workspaces (Phase C) ──────────────────────────────────────────────
  // A workspace is the piece of the cluster's parallel filesystem this project's
  // data lives on — and it is DELETED when it expires. The wizard is where one is
  // allocated; this is where an already-running project *sees the clock* and
  // spends an extension before the deadline. Read once when the Jobs view opens
  // (never polled: `ws_list` is a full SSH round trip and the number moves in
  // days, not seconds).
  const [wsRows, setWsRows] = useState<HpcWorkspace[]>([]);
  const [wsBusy, setWsBusy] = useState(false);
  // The read runs for the Jobs view AND — when the project records a workspace —
  // as soon as its host is reachable, because the expiry banner has to appear
  // without the user first opening a view they have no reason to visit.
  const wantWorkspaces = view === "jobs" || Boolean(project?.hpc?.workspace_id);
  useEffect(() => {
    if (!active || !wantWorkspaces || !projectDir || !primaryReady) return;
    let cancelled = false;
    void (async () => {
      try {
        const info = await wsAvailable(wsTargetForProject(projectDir));
        if (cancelled || !info.available) {
          if (!cancelled) setWsRows([]);
          return;
        }
        const list = await wsList(wsTargetForProject(projectDir));
        if (!cancelled) setWsRows(list);
      } catch {
        if (!cancelled) setWsRows([]);
      }
    })();
    return () => { cancelled = true; };
  }, [active, wantWorkspaces, projectDir, primaryReady]);

  // The workspace this project's tree actually lives in — the one whose expiry
  // deletes the host copy of the project, not merely "some data".
  const projectWs = useMemo(
    () => findProjectWorkspace(wsRows, project?.hpc, project?.remote?.remote_path),
    [wsRows, project?.hpc, project?.remote?.remote_path],
  );
  const [expiryDismissed, setExpiryDismissed] = useState("");
  const warnExpiry =
    shouldWarnExpiry(projectWs) && expiryDismissed !== `${projectWs?.id}:${projectWs?.remaining_days}`;

  // Spend one of a workspace's extensions. The filesystem it was allocated on has
  // to be repeated, so the row's own value is passed straight back.
  const extendWs = async (ws: HpcWorkspace) => {
    if (!projectDir) return;
    await promptText(
      {
        title: t("projectFilesView.extendWorkspaceDialogTitle"),
        body: t("projectFilesView.extendWorkspacePrompt", { id: ws.id }),
        label: t("projectFilesView.extendWorkspaceDaysLabel"),
        initial: "30",
        confirmLabel: t("projectFilesView.extendWorkspaceAction"),
        // A day count, so a non-number is refused where it was typed rather
        // than silently dropping the click on the floor as the prompt did.
        validate: (answer) =>
          Number.isFinite(Number(answer)) && Number(answer) >= 1
            ? null
            : t("projectFilesView.extendWorkspaceDaysInvalid"),
      },
      async (answer) => {
        const next = await wsExtend(
          wsTargetForProject(projectDir),
          ws.id,
          Number(answer),
          ws.filesystem,
        );
        setWsRows((rs) => rs.map((r) => (sameWorkspace(r, ws) ? { ...r, ...next } : r)));
      },
    );
  };

  // Move the project's host tree into another workspace — the escape hatch an
  // expiry makes inevitable (a primary's remote_path is otherwise fixed at
  // creation). Nothing is copied host-side: the new root starts empty and is
  // re-seeded from the LOCAL MIRROR, which is the durable copy. Whatever the old
  // workspace still holds stays there until it expires, so this must be said
  // before it happens, not after.
  const moveProjectTo = async (ws: HpcWorkspace) => {
    if (!projectId || !project?.remote) return;
    const folder = basename(project.remote.remote_path.replace(/\/+$/, "")) || projectId;
    const dest = projectPathIn(ws, folder);
    const ok = await confirmAction({
      title: t("projectFilesView.moveProjectTitle"),
      body: t("projectFilesView.confirmMoveProject", { dest }),
      confirmLabel: t("projectFilesView.moveProjectAction"),
      danger: true,
    });
    if (!ok) return;
    setWsBusy(true);
    try {
      // The pool caches the spec, so the connection has to be dropped around the
      // rewrite and re-opened against the new root.
      await invoke("remote_disconnect", { projectId }).catch(() => {});
      const updated = await moveProjectRoot(projectId, dest);
      useProjectsStore.setState((s) => ({
        projects: s.projects.map((p) => (p.id === projectId ? { ...p, ...updated } : p)),
      }));
      // Reconnect BEFORE re-anchoring: the anchor script rides the project's SSH
      // path, and between the disconnect above and this there is no session for
      // it to ride (on a password host it would have nothing to authenticate
      // with, and no prompt could be answered from here).
      // `viaLogin`: credential-less by necessity (there is no prompt to answer from
      // here), so it can only ride an existing master — never evidence of key auth.
      // `background: false`: this is the middle of a move the user clicked, and the
      // host it runs against is a cluster by construction — the dial policy's default
      // would refuse it on exactly the machines this flow exists for.
      await invoke("remote_connect", { projectId, viaLogin: true, background: false }).catch(
        () => {},
      );

      // Re-anchor: the record file gains a line naming the new workspace, and the
      // `workspace` symlink re-points. This is exactly the history the record
      // exists for — a project passes through several workspaces in a year.
      let logsDir = project.hpc?.logs_dir;
      const anchorRel = project.hpc?.anchor_rel;
      if (anchorRel) {
        try {
          const made = await wsAnchor(wsTargetForProject(projectDir), {
            anchorRel,
            workspacePath: ws.path,
            workspaceId: ws.id,
            projectName: project.name,
            makeLogs: true,
          });
          logsDir = made.logs_dir ?? logsDir;
        } catch {
          /* the move already succeeded; the anchor is a convenience */
        }
      }
      await setProjectHpc(projectId, {
        workspace_id: ws.id,
        workspace_path: ws.path,
        filesystem: ws.filesystem,
        anchor_dir: project.hpc?.anchor_dir,
        anchor_rel: anchorRel,
        logs_dir: logsDir,
      }).catch(() => {});
    } catch (e) {
      void showMessage({
        title: t("projectFilesView.moveProjectTitle"),
        body: t("projectFilesView.moveProjectFailed", { error: String(e) }),
        error: true,
      });
    } finally {
      setWsBusy(false);
    }
  };

  // Copy the home anchor's logs into the local mirror — the provenance record on
  // the machine the user actually reads logs on.
  const pullProjectLogs = async () => {
    const dir = project?.hpc?.logs_dir;
    if (!projectId || !dir) return;
    try {
      const n = await pullLogs(projectId, dir);
      await showMessage({
        title: t("projectFilesView.pullLogsDialogTitle"),
        body:
          n > 0
            ? t(n === 1 ? "projectFilesView.pulledLogsOne" : "projectFilesView.pulledLogsMany", { count: n })
            : t("projectFilesView.noLogsYet"),
      });
    } catch (e) {
      await showMessage({
        title: t("projectFilesView.pullLogsDialogTitle"),
        body: t("projectFilesView.copyLogsFailed", { error: String(e) }),
        error: true,
      });
    }
  };

  // Cancel a job (confirmed). Drops the row optimistically; the poll reconciles.
  const cancelJob = async (jobId: string, name: string) => {
    if (!projectDir) return;
    const ok = await confirmAction({
      title: t("projectFilesView.cancelJobDialogTitle"),
      body: t("projectFilesView.confirmCancelJob", { jobId, name: name ? ` (${name})` : "" }),
      confirmLabel: t("projectFilesView.cancelJobAction"),
      danger: true,
    });
    if (!ok) return;
    try {
      await slurmCancel(projectDir, jobId);
      setJobRows((rs) => rs.filter((r) => r.id !== jobId));
      if (projectId) useHpcJobsStore.getState().remove(projectId, jobId, "primary");
    } catch (e) {
      await showMessage({
        title: t("projectFilesView.cancelJobDialogTitle"),
        body: t("projectFilesView.cancelJobFailed", { error: String(e) }),
        error: true,
      });
    }
  };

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
        onLocalOnlyClick: projectId ? () => setShowAgentPrivacy(true) : undefined,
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

  useEffect(() => {
    if (active && effectiveGitRoot && !remoteBlocked) {
      refreshGit(effectiveGitRoot);
    } else if (!effectiveGitRoot || remoteBlocked) {
      // No repo to describe, or a remote pool that can't be asked — those are
      // real "we don't know" states, so the bar clears. Merely going inactive is
      // not: the counts stay put so the next reveal has something to show, and
      // the branch above refreshes them the moment it comes back.
      setGitStatus(null);
      setGitReadError(null);
      setUnpushedCommits([]);
    }
  }, [active, effectiveGitRoot, remoteBlocked, gitContextKey]);

  // The counts are one `git status` reading; nothing above re-reads them when
  // the repo moves under the view (an agent's or a terminal's add/commit/
  // checkout), so a bar read mid-edit went on offering "Add 163" after the
  // tree was clean. Follow the file tree's `fs-change` (its watch covers the
  // repo's index/HEAD/refs, `fs_watch.rs`), and in the Git view — which mounts
  // no tree, and must not steal the backend's single watch slot from one shown
  // elsewhere — re-read on entry and on a slow poll while it is on screen.
  //
  // The full reading follows `fs-change` only while the Git view — the bar —
  // is on screen, at most once a second and never twice at once
  // (`coalescedRun`). Elsewhere the event refreshes the project's pill dot (one
  // spawn, shared with the switcher, `stores/gitDirty`), which is what the Git
  // button's flag then shows; the full counts are re-read on show and on
  // entering the Git view (a scope with no project keeps the coalesced full
  // reading). Only events for this project's own tree count.
  const gitViewFullRef = useRef<CoalescedRun | null>(null);
  useEffect(() => {
    if (!active || !effectiveGitRoot || remoteBlocked) return;
    const root = effectiveGitRoot;
    const local = !project?.remote;
    const inGitView = view === "git";
    const full = coalescedRun(() => barScheduler.current?.request(), GIT_WATCH_COALESCE_MS);
    const dotProject = projectId;
    const dot =
      !inGitView && dotProject && projectDir
        ? coalescedRun(() => useGitDirtyStore.getState().refresh(dotProject, projectDir), GIT_WATCH_COALESCE_MS)
        : null;
    const unlisten = local
      ? subscribeTauri(() => listen<string>("fs-change", (event) => {
          if (projectDir && !fsChangeIsUnder(event?.payload, projectDir)) return;
          // No project to hang a dot on (the root scope): the counts, coalesced.
          (inGitView || !dot ? full : dot).request();
        }))
      : null;
    if (inGitView) {
      refreshGit(root);
      // The backstop poll below asks this coalesced reading.
      if (local) gitViewFullRef.current = full;
    }
    return () => {
      unlisten?.();
      full.cancel();
      dot?.cancel();
      if (gitViewFullRef.current === full) gitViewFullRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, effectiveGitRoot, remoteBlocked, project?.remote, view, gitContextKey, projectId, projectDir]);

  // The Git view's backstop for what `fs-change` misses (a commit made outside,
  // `.git` internals): every GIT_VIEW_POLL_MS while the Git view of a local
  // project shows and the window is in front (`usePoll`), through the effect's
  // coalesced full reading.
  const requestGitView = useCallback(() => gitViewFullRef.current?.request(), []);
  usePoll(requestGitView, GIT_VIEW_POLL_MS, {
    enabled: active && view === "git" && !!effectiveGitRoot && !remoteBlocked && !project?.remote,
    immediate: false,
  });

  // The gear dialog belongs to the project it was opened on; a project switch
  // reloads the filters under it, so close it rather than let it re-target.
  useEffect(() => {
    setShowSettings(false);
  }, [localFile, projectDir]);

  const handleAdd = async () => {
    if (!effectiveGitRoot) return;
    setGitBusy(true);
    setGitError(null);
    try {
      await invoke("git_add_all", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree) });
      refreshGit(effectiveGitRoot);
    } catch (e) {
      if (gitContextKey === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const handleCommitOpen = async () => {
    if (!effectiveGitRoot) return;
    setGitBusy(true);
    setGitError(null);
    try {
      const msg = await invoke<string>("git_generate_commit_message", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree) });
      setCommitMsg(msg);
      setTimeout(() => { if (gitContextKey === gitContextKeyRef.current) commitRef.current?.focus(); }, 50);
    } catch (e) {
      if (gitContextKey === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const handleCommitConfirm = async () => {
    if (!effectiveGitRoot || commitMsg === null) return;
    setGitBusy(true);
    setGitError(null);
    try {
      const summary = await invokeTrusted<string>("git_commit", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree), message: commitMsg });
      setGitReceipt(summary || t("gitChangeTree.committed"));
      setCommitMsg(null);
      refreshGit(effectiveGitRoot);
    } catch (e) {
      if (gitContextKey === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const exchange = gitStatus?.branch_exchange;
  const networkBranch = exchange?.state === "branch" ? exchange : null;
  const destinations = networkBranch?.destinations.filter((dest) =>
    dest.action !== "push" || dest.ahead > 0) ?? [];
  const networkAhead = networkBranch
    ? Math.max(networkBranch.ahead ?? 0, ...networkBranch.destinations.map((dest) => dest.ahead))
    : exchange ? 0 : unpushedCommits.length;
  const comparisonTracking = destinations.length === 1 && destinations[0].ahead > 0
    ? destinations[0].tracking ?? undefined
    : undefined;
  const canReviewOutgoing = exchange ? !!comparisonTracking : networkAhead > 0;
  const networkBehind = networkBranch ? networkBranch.behind ?? 0 : exchange ? 0 : gitStatus?.behind ?? 0;
  const canPublishRepo = exchange?.state === "no_remote" && project && projectId &&
    !onNestedRepo && !selectedGitWorktree;
  // The Git footer's actions, and the one of them that is the view's primary:
  // the next step a change has to take (commit what is staged, push what is
  // committed, add what is changed), then pull, then release.
  const gitCanAdd = !!gitStatus && gitStatus.unstaged + gitStatus.untracked > 0;
  const gitCanCommit = !!gitStatus && gitStatus.staged > 0;
  const gitCanPush = (!exchange && networkAhead > 0) || destinations.length > 0;
  const gitCanPull = networkBehind > 0;
  // Release: only once everything is pushed and nothing is incoming, on a
  // local project's own repo, and not when the tip already carries a tag.
  const gitCanRelease = !!gitStatus && !onNestedRepo && !project?.remote && gitStatus.has_remote && !gitStatus.head_tagged &&
    networkAhead === 0 && networkBehind === 0 && (!exchange || (!!networkBranch && destinations.length === 0 && !!networkBranch.upstream));
  const gitPrimary = gitCanCommit ? "commit" : gitCanPush ? "push" : gitCanAdd ? "add" : gitCanPull ? "pull" : gitCanRelease ? "release" : null;
  const gitBtn = (action: NonNullable<typeof gitPrimary>) => `settings-btn sm git-action-btn${gitPrimary === action ? " primary" : ""}`;
  // The inline change lists re-read whenever the status they summarise moves.
  const gitChangesKey = JSON.stringify([gitStatus, unpushedCommits]);
  const actionLabel = (dest: GitBranchDestination) => {
    const destination = `${dest.remote}/${dest.branch}`;
    if (dest.action === "publish") return t("projectFilesView.publishBranchTo", { destination });
    if (dest.action === "track") return t("projectFilesView.trackBranchTo", { destination });
    return t("projectFilesView.pushBranchTo", { count: dest.ahead, destination });
  };

  const handlePush = async () => {
    if (!effectiveGitRoot) return;
    const context = gitContextKey;
    const branch = networkBranch;
    let destination = destinations[0];
    setGitBusy(true);
    setGitError(null);
    try {
      if (destinations.length > 1) {
        const choice = await chooseOption({
          title: t("projectFilesView.choosePushTarget"),
          body: t("projectFilesView.choosePushTargetBody", { branch: branch?.branch ?? "" }),
          options: destinations.map((dest, index) => ({ id: String(index), label: actionLabel(dest) })),
          untested: "gitBranchExchange",
        });
        if (choice === null) return;
        destination = destinations[Number(choice)];
      }
      if (branch && !destination) return;
      if (branch && destination && destination.action !== "push" && destinations.length === 1) {
        const action = actionLabel(destination);
        const approved = await confirmAction({
          title: action,
          body: destination.action === "publish"
            ? t("projectFilesView.publishBranchBody", { branch: branch.branch, checkout: branch.checkout })
            : t("projectFilesView.trackBranchBody", { ahead: destination.ahead, behind: destination.behind }),
          confirmLabel: action,
        });
        if (!approved) return;
      }
      if (context !== gitContextKeyRef.current) return;
      const output = await invokeTrusted<string>("git_push", {
        projectDir: effectiveGitRoot,
        ...gitWorktreeArgs(selectedGitWorktree),
        projectId: onNestedRepo ? null : projectId ?? null,
        ...(branch && destination ? {
          branchAction: {
            kind: destination.action,
            branch: branch.branch,
            head: branch.head,
            checkout: branch.checkout,
            remote: destination.remote,
            remote_branch: destination.branch,
          },
        } : {}),
      });
      if (context !== gitContextKeyRef.current) return;
      if (destination) {
        const ref = `${destination.remote}/${destination.branch}`;
        setGitReceipt(t(destination.action === "track" ? "projectFilesView.trackedBranch" : "projectFilesView.pushedBranch", { destination: ref }));
      } else if (output) {
        setGitReceipt(output);
      }
      refreshGit(effectiveGitRoot);
    } catch (e) {
      if (context !== gitContextKeyRef.current) return;
      const error = String(e);
      if (/non-fast-forward|fetch first|stale info/i.test(error)) {
        setGitError(t("projectFilesView.pushRejected", { error }));
        setGitRecovery(destination?.remote ?? "");
      } else if (/timed out|timeout|connection.*(?:closed|reset)|broken pipe|unexpected disconnect|hung up|RPC failed|SSH session/i.test(error)) {
        setGitError(t("projectFilesView.pushUncertain", { error }));
        setGitRecovery(destination?.remote ?? "");
      } else {
        setGitError(error);
      }
    } finally {
      setGitBusy(false);
    }
  };

  const handlePushRecovery = async () => {
    if (!effectiveGitRoot || gitRecovery === null) return;
    const context = gitContextKey;
    setGitBusy(true);
    try {
      const destination = networkBranch?.destinations.find((dest) => dest.remote === gitRecovery);
      if (networkBranch && destination) {
        await invokeTrusted("git_push", {
          projectDir: effectiveGitRoot,
          ...gitWorktreeArgs(selectedGitWorktree),
          projectId: onNestedRepo ? null : projectId ?? null,
          branchAction: {
            kind: destination.action,
            branch: networkBranch.branch,
            head: networkBranch.head,
            checkout: networkBranch.checkout,
            remote: destination.remote,
            remote_branch: destination.branch,
            check_remote: true,
          },
        });
      } else {
        await invokeTrusted("git_fetch", {
          projectDir: effectiveGitRoot,
          ...gitWorktreeArgs(selectedGitWorktree),
          projectId: onNestedRepo ? null : projectId ?? null,
        });
      }
      if (context !== gitContextKeyRef.current) return;
      setGitRecovery(null);
      setGitError(null);
      await runRefreshGit(effectiveGitRoot);
      if (context === gitContextKeyRef.current && networkBranch?.upstream === `${destination?.remote}/${destination?.branch}`) {
        setPullRequest((n) => n + 1);
      }
    } catch (e) {
      if (context === gitContextKeyRef.current) setGitError(String(e));
    } finally {
      setGitBusy(false);
    }
  };

  const handleCreateBranch = async () => {
    if (!effectiveGitRoot) return;
    const context = gitContextKey;
    const branch = await promptText({
      title: t("projectFilesView.createBranch"),
      label: t("gitHistory.branchLabel"),
      validate: (value) => value.trim() ? null : t("projectFilesView.enterBranch"),
    }, async (value) => {
      if (context !== gitContextKeyRef.current) return;
      await invoke("git_checkout", {
        projectDir: effectiveGitRoot,
        ...gitWorktreeArgs(selectedGitWorktree),
        target: value.trim(),
        createBranch: true,
      });
    });
    if (branch !== null && context === gitContextKeyRef.current) refreshGit(effectiveGitRoot);
  };

  // Release: tag the branch's pushed tip and push only that tag
  // (`services::git_release`). The dialog opens on the backend's suggestion;
  // anything that blocks a release right now (push first, tag exists) is
  // said instead of offered.
  const handleRelease = async () => {
    if (!effectiveGitRoot || onNestedRepo) return;
    setGitBusy(true);
    setGitError(null);
    let preview: GitReleasePreview;
    try {
      preview = await invokeTrusted<GitReleasePreview>("git_release_preview", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree), projectId: projectId ?? null });
    } catch (e) {
      setGitError(String(e));
      setGitBusy(false);
      return;
    }
    setGitBusy(false);
    if (preview.problem && preview.category !== "tag_exists") {
      await showMessage({ title: t("projectFilesView.releaseBlockedTitle"), body: preview.problem, error: true });
      return;
    }
    let done = "";
    const tag = await promptText({
      title: <>{t("projectFilesView.releaseDialogTitle")} <UntestedTag id="gitRelease" /></>,
      body: [
        t("projectFilesView.releaseBody", {
          sha: preview.head?.slice(0, 7) ?? "",
          subject: preview.subject?.replace(/^\S+\s/, "") ?? "",
          branch: preview.branch ?? "",
          url: preview.url ?? "",
        }),
        preview.source ? t("projectFilesView.releaseSource", { file: preview.source }) : t("projectFilesView.releaseCounted"),
        preview.problem ?? "",
      ].filter(Boolean).join("\n\n"),
      label: t("projectFilesView.releaseLabel"),
      initial: preview.suggested,
      confirmLabel: t("projectFilesView.releaseConfirm"),
      validate: (value) => (/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(value.trim()) ? null : t("projectFilesView.releaseInvalid")),
    }, async (value) => {
      done = await invokeTrusted<string>("git_release_tag", { projectDir: effectiveGitRoot, ...gitWorktreeArgs(selectedGitWorktree), projectId: projectId ?? null, tag: value.trim() });
    });
    if (tag !== null && done) {
      refreshGit(effectiveGitRoot);
      await showMessage({ title: t("projectFilesView.releaseDoneTitle"), body: done });
    }
  };

  // Keep pending Git work visible from the Files view without keeping the
  // action controls in a separate header row. The colour matches the next
  // actionable step: add, then commit, then push.
  //
  // Outside the Git view the counts are only read on show, so the flag follows
  // the project's pill dot instead, which the `.git` watcher keeps current
  // (above); a nested repo, a remote project or no dot reading yet falls back
  // to the last counts.
  const dotLevel = useGitDirtyStore((s) => (projectId ? s.byId[projectId] : undefined));
  const dotFlag = view !== "git" && !onNestedRepo && !project?.remote && !activeBox ? dotFlagColor(dotLevel) : undefined;
  const gitPendingColor = dotFlag !== undefined
    ? dotFlag
    : !gitStatus?.is_repo
    ? null
    : gitStatus.unstaged + gitStatus.untracked > 0
      ? GIT_STATE_COLOR.modified
      : gitStatus.staged > 0
        ? GIT_STATE_COLOR.staged
        : networkAhead > 0 || destinations.some((dest) => dest.action === "publish")
          ? GIT_STATE_COLOR.unpushed
          : null;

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

  // The Files view's actions, at the right end of its one toolbar row (the
  // tree draws the row: breadcrumb and folder total on its left). The search
  // fold and ↻ act on the tree, which is only mounted in this view; import,
  // open in the file manager and the Downloads toggle act on the browsed
  // folder. Same chrome as every other toolbar button — see `toolbar-btn`.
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
      {importDrop.canImport && (
        <button
          type="button"
          className="toolbar-btn toolbar-btn--sm toolbar-btn--icon"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setImportMenu({ x: r.left, y: r.bottom + 2 });
          }}
          title={t("projectFilesView.importTitle")}
          aria-label={t("projectFilesView.importTitle")}
        >
          <ArrowDownIcon />
        </button>
      )}
      {importMenu && (
        <ContextMenuPortal
          x={importMenu.x}
          y={importMenu.y}
          onClose={() => setImportMenu(null)}
        >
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
        </ContextMenuPortal>
      )}
      {projectDir && !hostPinned && (
        <button
          type="button"
          className="toolbar-btn toolbar-btn--sm toolbar-btn--icon"
          onClick={openInOsBrowser}
          title={t("projectFilesView.openInFileManagerTitle")}
          aria-label={t("projectFilesView.openInFileManagerTitle")}
        >
          <ArrowUpRightIcon />
        </button>
      )}
      {!activeBox && projectDir && (
        <button
          type="button"
          className={`toolbar-btn toolbar-btn--sm toolbar-btn--icon${showDownloads ? " active" : ""}`}
          aria-pressed={showDownloads}
          onClick={() => setShowDownloads(!showDownloads)}
          title={t("projectFilesView.showDownloadsTitle")}
          aria-label={t("projectFilesView.showDownloadsTitle")}
        >
          <InboxIcon />
        </button>
      )}
    </>
  );

  const viewButtons = availableSidePanelViews(viewGates);
  const currentView = viewButtons.find((button) => button.view === view);
  const viewCount = (v: View) => {
    switch (v) {
      case "orange": return orangeFiles.length + newLocalFiles.length;
      case "sessions": return sessionRows.length;
      case "archive": return archivedTabs.length;
      case "jobs": return jobRows.length;
      default: return 0;
    }
  };
  const currentCount = railViewSwitcher ? viewCount(view) : 0;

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
      {railViewSwitcher && currentView && (
        <div className="side-dock-view">
          <h2 className="side-dock-view-title" data-view={view} tabIndex={-1}>
            {t(currentView.labelKey)}
            {currentCount > 0 && <span className="side-panel-orange-count">{currentCount}</span>}
            {view === "git" && gitPendingColor && (
              <span className="side-dock-git-flag" style={{ backgroundColor: gitPendingColor }} aria-hidden="true" />
            )}
          </h2>
          <UntestedTag id="lantern.sidePanel" />
          {view === "files" && <div className="side-dock-view-actions">{filesActions}</div>}
        </div>
      )}
      {/* Compact (docked subwindow) viewer: only the project-name/tags/source-
          switch header row is stripped. The view strip and each view's own
          toolbar row (the Files view's: breadcrumb, import, open-in-OS,
          downloads) render in both modes, the settings button moving to the
          strip's end, so a subwindow file viewer behaves identically to the
          side panel / Files (Project) tab except for that header row. */}
      {!compact && (
      <div className="side-panel-header">
        {pin}
        <span
          style={{
            flexShrink: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            cursor: !activeBox && project ? "default" : undefined,
          }}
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
        {/* Static project type tags (git / provider / SSH / scaffold). These are
            labels only — no interactivity — so they deliberately look nothing
            like the source switch below: a neutral chip whose kind colour is
            only its lamp (`--tag-color`). */}
        {!activeBox && headerTags.length > 0 && (
          <span className="side-panel-type-tags">
            {headerTags.map((tag) => {
              // The SSH tag carries a right-click menu (connect / manage · remote
              // machines); the rest stay pure labels.
              const isSsh = tag.key === "ssh" && !!project?.remote && !!projectId;
              const onTagClick = tag.onClick;
              return (
                <span
                  key={tag.key}
                  className="pill-popup-tag"
                  title={
                    isSsh
                      ? `${tag.title}\n${t("projectFilesView.sshTagContextHint")}`
                      : tag.title
                  }
                  style={{
                    "--tag-color": tag.color,
                    cursor: isSsh ? "context-menu" : onTagClick ? "pointer" : undefined,
                  } as React.CSSProperties}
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
              );
            })}
          </span>
        )}
        {/* Per-project Tabtivity Mobile opt-in. Deliberately NOT shaped like the
            tag chips beside it: those are static labels, this one is a live
            switch, and a chip that looked like them would invite reading it as
            another fact about the project. It is the header's own icon-button
            family instead — square, hover-lit, phone slashed while off. */}
        {/* Hide mode (`lib/projects/barHidden`): the pill menu's "Hide other
            projects" / "Show other projects" as a header switch. Only where
            the mode applies — a project on the unsliced strip; a box's slice
            ignores it. */}
        {soloAvailable && projectId && (
          <>
            <button
              type="button"
              className={`side-panel-mobile-btn side-panel-solo-btn${barHidden.solo ? " on" : ""}`}
              aria-pressed={barHidden.solo}
              aria-label={t(barHidden.solo ? "pill.showOtherProjects" : "pill.hideOtherProjects")}
              title={t(barHidden.solo ? "pill.showOtherProjectsTitle" : "pill.hideOtherProjectsTitle")}
              onClick={() => {
                // Hide mode keeps the project in scope, so turning it on from
                // a view of another project switches there first (as the pill does).
                if (!barHidden.solo && useTabsStore.getState().scope !== projectId) {
                  void useProjectsStore.getState().setActive(projectId);
                }
                void setBarSolo(!barHidden.solo);
              }}
            >
              <HideOthersIcon on={barHidden.solo} />
            </button>
            <UntestedTag id="barHidden.solo" />
          </>
        )}
        {/* "Open in <IDE>": only for a project whose tree carries IDE
            markers; the same rows as the pill menu's View group. */}
        {!activeBox && project && projectId && !isRootScope && !hostPinned && (
          <IdeHeaderButton projectId={projectId} projectName={project.name} />
        )}
        {mobileHostConnected && mobileEligible && (
          <button
            type="button"
            className={`side-panel-mobile-btn${mobileAccessOn ? " on" : ""}`}
            disabled={mobileAccessBusy}
            aria-pressed={mobileAccessOn}
            aria-haspopup="menu"
            aria-label={t("projectFilesView.mobileAccessAria", { name: project?.name ?? "" })}
            title={
              (mobileReach.kind === "all"
                ? t("projectFilesView.mobileAccessAllTitle")
                : mobileReach.kind === "some"
                  ? t("projectFilesView.mobileAccessSomeTitle", { phones: phoneReachLabel(mobileReach, t) })
                  : mobileReach.kind === "none"
                    ? t("projectFilesView.mobileAccessNoneTitle")
                    : t("projectFilesView.mobileAccessOffTitle"))
              + (mobileHost === "local" ? "" : ` ${t(HOST_REACH_KEY[mobileHost])}`)
            }
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMobilePicker({ x: r.left, y: r.bottom + 2 });
            }}
          >
            <MobileAccessIcon on={mobileAccessOn} />
          </button>
        )}
        {settingsButton}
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
        {/* Remote/Local file-source switch (remote SSH projects only). A live
            segmented control — NOT a tag — that flips the files view between the
            host tree over SFTP ("Remote") and the synced mirror ("Local"). It's
            right-aligned and styled as a switch so it never reads as one of the
            static tags above. */}
        {!activeBox && project?.remote && projectId && (
          <>
          {/* Breaker: drop the switch onto its own row so it left-aligns with the
              pin/name (header padding edge) instead of trailing the tags. */}
          <span style={{ flexBasis: "100%", width: 0, height: 0 }} />
          {hostPinned ? <UntestedTag id="sidePanelViews.pinned" /> : <FileSourceSwitch source={source} onChange={setSource} />}
          {/* Run-host picker — which REMOTE machine (primary or a worker) scripts
              and shells launched from this project run on, distinct from the source
              switch's read side. Deliberately absent on Local: there is only one
              local machine, so the control would have nothing to choose, and
              showing a machine name there would state the opposite of what happens
              (a Local-side ▶ runs in a local shell and the preference cannot
              overrule it — see `lib/terminal/pythonRun`'s `pythonRunPlan`). */}
          {source === "remote" && (
            <RunHostPicker
              projectId={projectId}
              pinned={hostPinned}
              primaryHost={project.remote.label || project.remote.host}
              computeHosts={project.compute_hosts}
            />
          )}
          {/* One-click SSH logout, shown while connected. Lives here (not on the
              project pill) so the pill stays status-only; the danger tint only
              appears on hover. */}
          {remoteSshState === "connected" && (
            <button
              type="button"
              className="side-panel-conn-logout"
              aria-label={t("projectFilesView.logoutAriaLabel", { host: project.remote.host })}
              title={t("projectFilesView.logoutTitle", {
                host: project.remote.host,
                vpn: project.remote.openvpn ? t("projectFilesView.logoutVpnSuffix") : "",
              })}
              onClick={() => logoutRemote(project)}
            >
              <span aria-hidden="true">⏻</span> {t("projectFilesView.logout")}
            </button>
          )}
          </>
        )}
      </div>
      )}
      </div>

      {hidden}

      {/* Compact (docked subwindow) viewer strips the whole header above, which
          is where the Remote/Local source switch normally lives — but a remote
          project still needs it here to flip the tree between host and mirror.
          It gets its own row in the header's place: ABOVE the Files/Git/Search/
          Apps toolbar, so the compact viewer stacks source-switch → view row →
          content in the same order the side panel does. Deliberately NOT gated
          on the files view — the side panel's switch is always up, and a row
          that appeared only under "Files" would shove the toolbar up and down on
          every view change. */}
      {/* Not on a pinned project: it has no switch, so the row has no job. */}
      {compact && !activeBox && project?.remote && !hostPinned && projectId && (
        <div className="side-panel-source side-panel-source--compact">
          <FileSourceSwitch source={source} onChange={setSource} />
          {/* Remote side only, same reason as the full header's copy above — and
              this is the compact (docked subwindow) viewer, where the switch and
              the picker sit on one narrow row and a stale machine name beside a
              Local tag is at its most misleading. */}
          {source === "remote" && (
            <RunHostPicker
              projectId={projectId}
              pinned={hostPinned}
              primaryHost={project.remote.label || project.remote.host}
              computeHosts={project.compute_hosts}
            />
          )}
        </div>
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
        {viewButtons.map(({ view: v, labelKey, Icon }, i) => {
          const count = viewCount(v);
          const title =
            v === "orange"
              ? t("projectFilesView.divergedFilesTitle", { count })
              : v === "sessions"
                ? t("projectFilesView.persistentSessionsTitle", { count })
                : v === "archive"
                  ? t("tabArchive.viewTitle", { count })
                  : v === "jobs"
                    ? t("projectFilesView.slurmJobsTitle", { count })
                    : undefined;
          return (
            <button
              key={v}
              className={`toolbar-btn toolbar-btn--sm toolbar-btn--tab${view === v ? " active" : ""}${v === "git" && gitPendingColor ? " toolbar-btn--flagged" : ""}`}
              aria-pressed={view === v}
              data-view={v}
              onClick={() => setView(v)}
              title={title ?? t(labelKey)}
              aria-label={title ?? t(labelKey)}
            >
              <Icon />
              <span className="toolbar-btn-label">{t(labelKey)}</span>
              <SideViewKey n={i} />
              {count > 0 && <span className="side-panel-orange-count">{count}</span>}
              {v === "git" && gitPendingColor && (
                <span
                  className="toolbar-btn-flag"
                  style={{ backgroundColor: gitPendingColor }}
                  aria-hidden="true"
                />
              )}
            </button>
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
        <div key="expiry" className={`hpc-expiry-banner tone-${expiryTone(projectWs)}`}>
          <span>
            {t("projectFilesView.expiryPre")} <strong>{projectWs.id}</strong> — {remainingLabel(projectWs)}.{" "}
            {t("projectFilesView.expiryPost")}
          </span>
          <div className="hpc-expiry-actions">
            <button type="button" onClick={() => void extendWs(projectWs)}>
              {t("projectFilesView.extendEllipsis")}
            </button>
            <button type="button" onClick={() => setView("jobs")}>
              {t("projectFilesView.workspaces")}
            </button>
            <button
              type="button"
              title={t("projectFilesView.dismissExpiryTitle")}
              onClick={() => setExpiryDismissed(`${projectWs.id}:${projectWs.remaining_days}`)}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
      )}
      </FloatingBanners>

      {view === "git" && (
        <>
        <div className="side-panel-scroll" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflowY: "auto" }}>
          {nestedRoot && (
            <div className="nested-repo-toggle" role="group" aria-label={t("projectFilesView.gitRepositoryAriaLabel")}>
              <button
                type="button"
                className={`nested-repo-pill${!onNestedRepo ? " active" : ""}`}
                title={projectDir}
                onClick={() => setPreferProjectRepo(true)}
              >
                {project?.name || t("projectFilesView.projectFallback")}
              </button>
              <button
                type="button"
                className={`nested-repo-pill${onNestedRepo ? " active" : ""}`}
                title={nestedRoot}
                onClick={() => setPreferProjectRepo(false)}
              >
                {basename(nestedRoot) || nestedRoot}
              </button>
            </div>
          )}
          <GitHistory
            projectDir={effectiveGitRoot}
            projectId={onNestedRepo ? undefined : project?.remote ? projectId ?? undefined : undefined}
            remote={!onNestedRepo && !!project?.remote}
            hostPinned={hostPinned}
            site={source === "local" ? "mirror" : "host"}
            authProjectId={onNestedRepo ? undefined : projectId ?? undefined}
            onChanged={() => effectiveGitRoot && refreshGit(effectiveGitRoot)}
            onWorktreeChanged={onGitWorktreeChanged}
            actionsBusy={gitBusy || commitMsg !== null}
            selectionBusy={gitBusy}
            connected={active && !remoteBlocked}
            pullRequest={pullRequest}
            upstream={networkBranch && (networkBranch.ahead !== null || networkBranch.behind !== null)
              ? t("projectFilesView.branchCounts", {
                  destination: networkBranch.upstream ?? networkBranch.branch,
                  ahead: networkBranch.ahead ?? 0,
                  behind: networkBranch.behind ?? 0,
                })
              : undefined}
            // The files behind Add / Commit / Push, inline above the history
            // (they were popovers off the footer's carets until 2026-11-22).
            // Read only while the repo is reachable: a remote read over a dead
            // session would hang.
            changes={!activeBox && gitStatus?.is_repo && projectDir && active && !remoteBlocked && (
              <div className="git-change-groups">
                {gitCanAdd && (
                  <GitChangeGroup key={gitContextKey + "unstaged"} contextKey={gitContextKey} title={t("gitChangeTree.groupUnstaged")}
                    meta={String(gitStatus.unstaged + gitStatus.untracked)}
                    projectDir={effectiveGitRoot} worktree={selectedGitWorktree} scope="unstaged" refreshKey={gitChangesKey}
                    disabled={gitBusy || commitMsg !== null} onBusy={setGitBusy} onChanged={() => refreshGit(effectiveGitRoot)} />
                )}
                {gitCanCommit && (
                  <GitChangeGroup key={gitContextKey + "staged"} contextKey={gitContextKey} title={t("gitChangeTree.groupStaged")}
                    meta={String(gitStatus.staged)}
                    projectDir={effectiveGitRoot} worktree={selectedGitWorktree} scope="staged" refreshKey={gitChangesKey}
                    disabled={gitBusy || commitMsg !== null} onBusy={setGitBusy} onChanged={() => refreshGit(effectiveGitRoot)} />
                )}
                {gitCanPush && canReviewOutgoing && (
                  <GitChangeGroup key={gitContextKey + "unpushed"} contextKey={gitContextKey}
                    title={networkBranch?.upstream
                      ? t("gitChangeTree.groupOutgoingTo", { destination: networkBranch.upstream })
                      : t("gitChangeTree.groupOutgoing")}
                    meta={networkAhead > 0 ? t(networkAhead === 1 ? "gitChangeTree.commitsOne" : "gitChangeTree.commitsMany", { count: networkAhead }) : undefined}
                    projectDir={effectiveGitRoot} worktree={selectedGitWorktree} scope="unpushed" refreshKey={gitChangesKey}
                    comparisonCheckout={networkBranch?.checkout} comparisonHead={networkBranch?.head} comparisonTracking={comparisonTracking}
                    disabled={gitBusy || commitMsg !== null} onBusy={setGitBusy} onChanged={() => refreshGit(effectiveGitRoot)} />
                )}
              </div>
            )}
          />
        </div>
        {/* Add / Commit / Push live at the FOOT of the panel, below the history
            they act on — the same place every other "do it" control in the app
            sits, and out of the scroll area so they stay reachable however far
            down the log you are. The commit box is rendered above the buttons
            for that reason too: the footer grows upward, so the confirm stays
            the bottom-most thing. One of the buttons is the primary
            (`gitPrimary`); the files each acts on are listed inline above. */}
        {!activeBox && gitStatus?.is_repo && (
          <div className="sp-foot git-action-bar">
            {commitMsg !== null && (
              <textarea
                ref={commitRef}
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                rows={7}
                className="git-commit-input"
                data-steering-field
              />
            )}
            {commitMsg !== null ? (
              <>
                <button className="settings-btn sm primary git-action-btn" disabled={gitBusy} onClick={handleCommitConfirm} title={t("projectFilesView.confirmCommitTitle")}>
                  <span data-testid="commit-bar" className="git-step-dot" style={{ background: GIT_STATE_COLOR.staged }} />
                  <CheckIcon /><span className="git-btn-label">{t("projectFilesView.confirm")}</span>
                </button>
                <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => setCommitMsg(null)} title={t("projectFilesView.goBackTitle")}>
                  <ArrowLeftIcon /><span className="git-btn-label">{t("projectFilesView.back")}</span>
                </button>
              </>
            ) : (
              <>
                {gitCanAdd && (
                  <button className={gitBtn("add")} disabled={gitBusy} onClick={handleAdd} title={t("projectFilesView.stageAllTitle", { count: gitStatus.unstaged + gitStatus.untracked })}>
                    <span data-testid="add-bar" className="git-step-dot" style={{ background: GIT_STATE_COLOR.modified }} />
                    <PlusIcon /><span className="git-btn-label">{t("projectFilesView.add", { count: gitStatus.unstaged + gitStatus.untracked })}</span>
                  </button>
                )}
                {gitCanCommit && (
                  <button className={gitBtn("commit")} disabled={gitBusy} onClick={handleCommitOpen} title={t("projectFilesView.commitStagedTitle", { count: gitStatus.staged })}>
                    <span data-testid="commit-bar" className="git-step-dot" style={{ background: GIT_STATE_COLOR.staged }} />
                    <CheckIcon /><span className="git-btn-label">{t("projectFilesView.commit", { count: gitStatus.staged })}</span>
                  </button>
                )}
                {exchange?.state === "detached" && (
                  <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => void handleCreateBranch()}>
                    {t("projectFilesView.detachedCreateBranch")} <UntestedTag id="gitBranchExchange" />
                  </button>
                )}
                {exchange?.state === "unborn" && (
                  <span className="git-branch-status">{t("projectFilesView.unbornBranch", { branch: exchange.branch })}</span>
                )}
                {exchange?.state === "no_remote" && !canPublishRepo && (
                  <span className="git-branch-status">{t("projectFilesView.noRemoteBranch", { branch: exchange.branch })}</span>
                )}
                {canPublishRepo && (
                  <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => setPublishContext(gitContextKey)}>
                    {t("pill.publishEllipsis")} <UntestedTag id="gitBranchExchange" />
                  </button>
                )}
                {gitCanPush && (
                  <button className={gitBtn("push")} disabled={gitBusy || gitRecovery !== null} onClick={handlePush} title={exchange ? undefined : t(networkAhead === 1 ? "projectFilesView.pushCommitOneTitle" : "projectFilesView.pushCommitManyTitle", { count: networkAhead })}>
                    <span data-testid="push-bar" className="git-step-dot" style={{ background: GIT_STATE_COLOR.unpushed }} />
                    <ArrowUpIcon />
                    <span className="git-btn-label">{destinations.length > 1
                      ? t("projectFilesView.choosePushTarget")
                      : destinations[0] ? actionLabel(destinations[0]) : t("projectFilesView.push", { count: networkAhead })}</span>
                    {exchange && <UntestedTag id="gitBranchExchange" />}
                  </button>
                )}
                {/* The preview it opens is GitHistory's pull panel, above. */}
                {gitCanPull && (
                  <button
                    className={gitBtn("pull")}
                    disabled={gitBusy}
                    onClick={() => setPullRequest((n) => n + 1)}
                    title={t("projectFilesView.pullTitle", { count: networkBehind })}
                  >
                    <ArrowDownIcon /><span className="git-btn-label">{t("projectFilesView.pull", { count: networkBehind })}</span>
                  </button>
                )}
                {gitCanRelease && (
                  <button className={gitBtn("release")} disabled={gitBusy} onClick={() => void handleRelease()} title={t("projectFilesView.releaseTitle")}>
                    <TagIcon /><span className="git-btn-label">{t("projectFilesView.release")}</span>
                    <UntestedTag id="gitRelease" />
                  </button>
                )}
              </>
            )}
            {exchange?.state === "error" && (
              <>
                <ErrorNote className="git-action-error" error={t("projectFilesView.branchComparisonFailed", { error: exchange.error })} />
                <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => refreshGit(effectiveGitRoot)}>{t("projectFilesView.retryGitStatus")}</button>
              </>
            )}
            {gitRecovery !== null && (
              <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => void handlePushRecovery()}>{t("projectFilesView.fetchPushTarget")}</button>
            )}
            {gitError && <ErrorNote className="git-action-error" error={gitError} />}
            {!gitError && receipt?.context === gitContextKey && <span role="status" className="git-action-receipt">{receipt.text}</span>}
            {/* An agent's push request for this project (`services::git_push_mcp`):
                the card that approves or dismisses it, beside the user's own Push. */}
            {!onNestedRepo && <GitPushProposals projectId={projectId} />}
          </div>
        )}
        {!activeBox && !gitStatus?.is_repo && gitReadError && (
          <div className="sp-foot git-action-bar">
            <ErrorNote className="git-action-error" error={t("projectFilesView.gitStatusFailed", { error: gitReadError })} />
            <button className="settings-btn sm git-action-btn" disabled={gitBusy} onClick={() => refreshGit(effectiveGitRoot)}>{t("projectFilesView.retryGitStatus")}</button>
          </div>
        )}
        {project && projectId && publishContext === gitContextKey && (
          <PublishWindow
            project={project}
            showSource
            onClose={() => setPublishContext(null)}
            onPublish={async (provider, visibility, source) => {
              const result = await useProjectsStore.getState().publishProject(projectId, provider, visibility, source);
              if (publishContext === gitContextKeyRef.current) refreshGit(effectiveGitRoot);
              return result;
            }}
          />
        )}
        </>
      )}

      {view === "orange" && (
        <div className="side-panel-scroll sp-list-view diverged-view" style={{ flex: 1, overflowY: "auto" }}>
          <div className="sp-toolbar orange-take-newer">
            <label className="tmux-scope-toggle" title={t("projectFilesView.takeNewerAutoTitle")}>
              <input
                type="checkbox"
                checked={takeNewer ?? false}
                disabled={!projectId || takeNewer === undefined}
                onChange={(e) => {
                  if (!projectId) return;
                  const on = e.target.checked;
                  useSyncStore
                    .getState()
                    .setTakeNewer(projectId, on)
                    .catch((err: unknown) =>
                      setOrangeError(t("projectFilesView.takeNewerAutoFailed", { error: String(err) })),
                    );
                }}
              />
              {t("projectFilesView.takeNewerAuto")}
              <UntestedTag id="projectFilesView.takeNewerAuto" />
            </label>
          </div>
          {takeNewer && !anyAutoSync && (
            <p className="sp-note">{t("projectFilesView.takeNewerAutoNoAuto")}</p>
          )}
          {orangeError && (
            <div className="project-files-sync-result" role="alert">
              <ErrorNote as="span" error={orangeError} />
              <button
                className="file-tree-up"
                onClick={() => setOrangeError(null)}
                title={t("common.close")}
                aria-label={t("common.close")}
              >
                <CloseIcon />
              </button>
            </div>
          )}
          {orangeFiles.length === 0 && newLocalFiles.length === 0 ? (
            <p className="sp-note">{t("projectFilesView.noDivergedFiles")}</p>
          ) : (
            <>
              {/* Bulk "…for all" resolution: take one side for every diverged
                  file at once. Both are destructive to the losing side — and by
                  definition every file here has content on BOTH sides — so each
                  goes through the shared transfer confirmation, which names the
                  losing files rather than only counting them. Icon buttons in
                  the group's head (not a text button per row) so it stays one
                  line. */}
              {orangeFiles.length > 0 && (
              <>
              <div className="sp-head orange-head">
                <span>{t("projectFilesView.divergedCount", { count: orangeFiles.length })}</span>
                <UntestedTag id="projectFilesView.3" />
                <div className="sp-head-end orange-file-actions">
                  <button
                    type="button"
                    className="orange-file-act orange-file-act--icon orange-file-act--remote"
                    aria-label={t("projectFilesView.takeRemoteAllAria")}
                    title={t("projectFilesView.takeRemoteAllTitle")}
                    disabled={remoteBlocked || bulkFiles.length === 0}
                    onClick={() => {
                      if (!projectId) return;
                      void (async () => {
                        const ok = await confirmSyncTransfer({
                          projectId,
                          direction: "pull",
                          relPath: "",
                          isDir: true,
                          label: project?.name ?? projectId,
                          relPaths: bulkFiles,
                          force: true,
                        });
                        if (!ok) return;
                        setOrangeError(null);
                        noteResolveFailures(
                          await useSyncStore.getState().resolveAll(projectId, bulkFiles, "host"),
                        );
                      })();
                    }}
                  >
                    <ArrowDownIcon />
                  </button>
                  <button
                    type="button"
                    className="orange-file-act orange-file-act--icon orange-file-act--local"
                    aria-label={t("projectFilesView.keepLocalAllAria")}
                    title={t("projectFilesView.keepLocalAllTitle")}
                    disabled={remoteBlocked || bulkFiles.length === 0}
                    onClick={() => {
                      if (!projectId) return;
                      void (async () => {
                        const ok = await confirmSyncTransfer({
                          projectId,
                          direction: "push",
                          relPath: "",
                          isDir: true,
                          label: project?.name ?? projectId,
                          relPaths: bulkFiles,
                          force: true,
                        });
                        if (!ok) return;
                        setOrangeError(null);
                        noteResolveFailures(
                          await useSyncStore.getState().resolveAll(projectId, bulkFiles, "local"),
                        );
                      })();
                    }}
                  >
                    <ArrowUpIcon />
                  </button>
                  <button
                    type="button"
                    className="orange-file-act orange-file-act--icon"
                    aria-label={t("projectFilesView.takeNewerAllAria")}
                    title={t("projectFilesView.takeNewerAllTitle")}
                    disabled={remoteBlocked || newerSplit.host.length + newerSplit.local.length === 0}
                    onClick={() => {
                      if (!projectId) return;
                      void (async () => {
                        // ONE confirmation for both directions, naming each
                        // side's files: a second ask would only come up once the
                        // first transfer finished — minutes later, maybe over
                        // another project.
                        const ok = await confirmSyncTransfer({
                          projectId,
                          relPath: "",
                          isDir: true,
                          label: project?.name ?? projectId,
                          newer: newerSplit,
                          force: true,
                        });
                        if (!ok) return;
                        setOrangeError(null);
                        const outcomes: SyncResolveOutcome[] = [];
                        if (newerSplit.host.length > 0) {
                          outcomes.push(
                            await useSyncStore.getState().resolveAll(projectId, newerSplit.host, "host"),
                          );
                        }
                        if (newerSplit.local.length > 0)
                          outcomes.push(
                            await useSyncStore.getState().resolveAll(projectId, newerSplit.local, "local"),
                          );
                        noteResolveFailures(...outcomes);
                      })();
                    }}
                  >
                    <ArrowsHorizontalIcon />
                  </button>
                  <UntestedTag id="projectFilesView.takeNewerAll" />
                  <SyncHandoffButton
                    projectId={projectId}
                    connected={!remoteBlocked}
                    disabled={conflictFiles.length === 0 || !mirrorRoot}
                    className="orange-file-act"
                    label={t("syncHandoff.buttonCount", { count: conflictFiles.length })}
                    title={t("syncHandoff.bulkTitle")}
                    collect={(progress) =>
                      collectHandoffFiles({
                        projectId: projectId ?? "",
                        rels: conflictFiles,
                        mirrorRoot: mirrorRoot ?? "",
                        remotePath: project?.remote?.remote_path ?? "",
                        byPath: syncMap,
                        progress,
                      })
                    }
                  />
                  <UntestedTag id="syncHandoff.panel" />
                  <button
                    type="button"
                    className="orange-file-act orange-file-act--icon orange-file-act--delete"
                    aria-label={t("projectFilesView.deleteAllAria")}
                    title={t("projectFilesView.deleteAllTitle")}
                    disabled={remoteBlocked || deleteSplit.host.length + deleteSplit.local.length === 0}
                    // Every row's 🗑 at once: each file deleted on one side loses
                    // its surviving copy too. One confirmation per side, each
                    // naming the files whose last copy it removes.
                    onClick={() => {
                      if (!projectId) return;
                      void (async () => {
                        setOrangeError(null);
                        const outcomes: SyncResolveOutcome[] = [];
                        for (const side of ["host", "local"] as const) {
                          const relPaths = deleteSplit[side];
                          if (relPaths.length === 0) continue;
                          const ok = await confirmSyncTransfer({
                            projectId,
                            deleteSide: side,
                            relPath: "",
                            isDir: true,
                            label: project?.name ?? projectId,
                            relPaths,
                          });
                          if (ok)
                            outcomes.push(
                              await useSyncStore.getState().applyDeleteAll(projectId, relPaths, side),
                            );
                        }
                        noteResolveFailures(...outcomes);
                      })();
                    }}
                  >
                    <TrashIcon />
                  </button>
                  <UntestedTag id="projectFilesView.deleteAll" />
                </div>
              </div>
              <label
                className="tmux-scope-toggle orange-bulk-exclude"
                title={t("projectFilesView.excludeBothChangedTitle")}
              >
                <input
                  type="checkbox"
                  checked={excludeBothChanged}
                  onChange={(e) => setExcludeBothChanged(e.target.checked)}
                />
                {t("projectFilesView.excludeBothChanged")}
                <UntestedTag id="projectFilesView.excludeBothChanged" />
              </label>
              </>
              )}
              {orangeFiles.map((rel) => {
                const rowHostMtime = syncMap?.[rel]?.hostMtime;
                const rowLocalMtime = syncMap?.[rel]?.localMtime;
                const rowHostChecked = syncMap?.[rel]?.hostChecked ?? false;
                const rowHostDiverged = syncMap?.[rel]?.hostDiverged ?? false;
                const rowLocalDiverged = syncMap?.[rel]?.localDiverged ?? false;
                const mtimeCue = mtimeDivergenceCue(
                  t,
                  rowHostMtime,
                  rowLocalMtime,
                  rowHostDiverged,
                  rowLocalDiverged,
                  rowHostChecked,
                );
                // "Remote only" / "Local only": the other side has no file at
                // all, so the action that would act on it is a no-op — disable
                // it rather than leave a button that errors when clicked. What a
                // one-sided deletion gets INSTEAD is the 🗑 action below: the
                // arrows can only undo the deletion (restore the gone side from
                // the surviving copy), so without it a file deleted locally kept
                // resurrecting from the host however often it was deleted.
                const noHostFile = rowHostMtime == null;
                const noLocalFile = rowLocalMtime == null;
                // Which side a 🗑 would delete: the surviving copy of a file
                // deleted on exactly one side (`deleteSideOf`).
                const deleteSide = deleteSideOf(syncMap?.[rel]);
                // Deleted on BOTH sides since the last sync: nothing to
                // transfer, nothing to merge — the only sensible action left is
                // to stop tracking the entry.
                const goneBoth = noHostFile && noLocalFile;
                // The row's chip: which side moved, as one letter (the cue's
                // word is its title and the second line). Gone on both: D;
                // only the host's copy moved or is left: R; the local one: L;
                // both changed: B.
                const chip = goneBoth ? "D"
                  : noHostFile ? "L"
                  : noLocalFile ? "R"
                  : rowHostDiverged && rowLocalDiverged ? "B"
                  : rowHostDiverged ? "R"
                  : rowLocalDiverged ? "L"
                  : "=";
                const chipColor = chip === "B" ? "var(--warning)"
                  : mtimeCue.tone === "remote" ? "var(--warning)"
                  : mtimeCue.tone === "local" ? "var(--success)"
                  : "var(--text-secondary)";
                return (
                  <div key={rel} className="sp-row sp-row--two orange-file-row" title={rel}>
                    <span className="sp-row-state">
                      <span className="sp-chip" style={{ color: chipColor }} title={mtimeCue.text}>{chip}</span>
                    </span>
                    <span className="sp-row-act" />
                    <button
                      type="button"
                      className="sp-row-main orange-file-name"
                      disabled={!mirrorRoot || goneBoth}
                      title={mirrorRoot && !goneBoth ? t("projectFilesView.openFileTitle", { rel }) : rel}
                      onClick={() => {
                        if (!mirrorRoot) return;
                        const abs = `${mirrorRoot}/${rel}`;
                        // Open the diverged file in the three-way merge viewer
                        // (local mirror ⇄ merged ⇄ remote host, PyCharm-style), so
                        // the user can take changes from either side per block and
                        // resolve the divergence in one place.
                        openLinkedFile(undefined, dirname(abs), {
                          path: abs,
                          viewer: "syncmerge",
                          label: basename(abs),
                        });
                      }}
                    >
                      <span className="sp-row-text">
                        <span className="sp-row-name">{rel}</span>
                        <span className="sp-row-sub">
                          <span
                            className={`orange-mtime-badge orange-mtime-badge--${mtimeCue.tone}`}
                            title={mtimeCue.title}
                          >
                            {mtimeCue.text}
                          </span>
                          {" · "}
                          {mtimeCue.title.split("\n").join(" · ")}
                        </span>
                      </span>
                    </button>
                {goneBoth ? (
                  <div className="sp-row-meta orange-file-actions">
                    {/* Deselecting drops the row to state "none" immediately and
                        stops tracking; the manifest keeps an inert unselected
                        marker (the backend prune only runs for entries still
                        selected). No transfer, nothing deleted. */}
                    <button
                      type="button"
                      className="orange-file-act"
                      title={t(
                        rowHostChecked
                          ? "projectFilesView.forgetFileTitle"
                          : "projectFilesView.forgetFileUncheckedTitle",
                      )}
                      onClick={() => {
                        if (projectId)
                          void useSyncStore.getState().markSelected(projectId, [rel], false, false);
                      }}
                    >
                      {t("projectFilesView.forgetFile")}
                    </button>
                  </div>
                ) : (
                <div className="sp-row-meta orange-file-actions">
                  <button
                    type="button"
                    className="orange-file-act orange-file-act--icon orange-file-act--remote"
                    aria-label={t("projectFilesView.takeRemoteAria")}
                    title={t(noHostFile ? "projectFilesView.noRemoteCopyTitle" : "projectFilesView.takeRemoteTitle")}
                    disabled={remoteBlocked || noHostFile}
                    // Per-row take-a-side: the other side's copy of this file is
                    // gone the moment it runs, and this row exists precisely
                    // because both sides hold something. Ask, naming the file.
                    onClick={() => {
                      if (!projectId) return;
                      void (async () => {
                        const ok = await confirmSyncTransfer({
                          projectId,
                          direction: "pull",
                          relPath: rel,
                          isDir: false,
                          label: basename(rel) || rel,
                          force: true,
                        });
                        if (!ok) return;
                        setOrangeError(null);
                        try {
                          await useSyncStore.getState().pull(projectId, rel);
                        } catch (e) {
                          setOrangeError(String(e));
                        }
                      })();
                    }}
                  >
                    <ArrowDownIcon />
                  </button>
                  <button
                    type="button"
                    className="orange-file-act orange-file-act--icon orange-file-act--local"
                    aria-label={t("projectFilesView.keepLocalAria")}
                    title={t(noLocalFile ? "projectFilesView.noLocalCopyTitle" : "projectFilesView.keepLocalTitle")}
                    disabled={remoteBlocked || noLocalFile}
                    onClick={() => {
                      if (!projectId) return;
                      void (async () => {
                        const ok = await confirmSyncTransfer({
                          projectId,
                          direction: "push",
                          relPath: rel,
                          isDir: false,
                          label: basename(rel) || rel,
                          force: true,
                        });
                        if (!ok) return;
                        setOrangeError(null);
                        try {
                          const why = pushFailure(await useSyncStore.getState().push(projectId, rel, true));
                          if (why) setOrangeError(why);
                        } catch (e) {
                          setOrangeError(String(e));
                        }
                      })();
                    }}
                  >
                    <ArrowUpIcon />
                  </button>
                  {deleteSide && (
                    <button
                      type="button"
                      className="orange-file-act orange-file-act--icon orange-file-act--delete"
                      aria-label={t(
                        deleteSide === "host"
                          ? "projectFilesView.deleteHostAria"
                          : "projectFilesView.deleteLocalAria",
                      )}
                      title={t(
                        deleteSide === "host"
                          ? "projectFilesView.deleteHostTitle"
                          : "projectFilesView.deleteLocalTitle",
                      )}
                      disabled={remoteBlocked}
                      // Complete the deletion instead of undoing it: delete the
                      // surviving copy on the other side. Destroys the file's
                      // LAST copy anywhere, so it goes through the shared sync
                      // confirm dialog's delete variant, which says exactly that.
                      onClick={() => {
                        if (!projectId) return;
                        void (async () => {
                          const ok = await confirmSyncTransfer({
                            projectId,
                            deleteSide,
                            relPath: rel,
                            isDir: false,
                            label: basename(rel) || rel,
                          });
                          if (ok)
                            await useSyncStore
                              .getState()
                              .applyDelete(projectId, rel, deleteSide);
                        })();
                      }}
                    >
                      <TrashIcon />
                    </button>
                  )}
                </div>
                )}
                  </div>
                );
              })}
              {/* NEW local-only files: exist in the mirror, never synced, so
                  the host has no copy. A section of its own rather than rows in
                  the amber list above, because the vocabulary differs — nothing
                  to merge, no remote side to take, no deletion to complete; the
                  whole offer is "upload" (or leave it local). Without this
                  section such a file was invisible everywhere: the remote tree
                  lists the host's readdir, and the amber list only knows files
                  the manifest has seen. */}
              {newLocalFiles.length > 0 && (
                <>
                  <div className="sp-head orange-head">
                    <span>{t("projectFilesView.newLocalCount", { count: newLocalFiles.length })}</span>
                    <UntestedTag id="projectFilesView.4" />
                    <div className="sp-head-end orange-file-actions">
                      <button
                        type="button"
                        className="orange-file-act orange-file-act--icon orange-file-act--local"
                        aria-label={t("projectFilesView.uploadNewAllAria")}
                        title={t("projectFilesView.uploadNewAllTitle")}
                        disabled={remoteBlocked}
                        onClick={() => {
                          if (!projectId) return;
                          void (async () => {
                            const ok = await confirmSyncTransfer({
                              projectId,
                              direction: "push",
                              relPath: "",
                              isDir: true,
                              label: project?.name ?? projectId,
                              relPaths: newLocalFiles,
                            });
                            if (!ok) return;
                            await useSyncStore
                              .getState()
                              .resolveAll(projectId, newLocalFiles, "local");
                          })();
                        }}
                      >
                        <ArrowUpIcon />
                      </button>
                    </div>
                  </div>
                  {newLocalFiles.map((rel) => (
                    <div key={rel} className="sp-row orange-file-row" title={rel}>
                      <span className="sp-row-state">
                        <span className="sp-chip" title={t("projectFilesView.newLocalChipTitle")}>N</span>
                      </span>
                      <span className="sp-row-act" />
                      <button
                        type="button"
                        className="sp-row-main orange-file-name"
                        disabled={!mirrorRoot}
                        title={
                          mirrorRoot
                            ? t("projectFilesView.openFileTitle", { rel })
                            : rel
                        }
                        onClick={() => {
                          if (!mirrorRoot) return;
                          const abs = `${mirrorRoot}/${rel}`;
                          // Plain open (no merge viewer): there is no host copy
                          // to merge against — this is just the local file.
                          openLinkedFile(undefined, dirname(abs), {
                            path: abs,
                            viewer: viewerForPath(abs),
                            label: basename(abs),
                          });
                        }}
                      >
                        <span className="sp-row-name">{rel}</span>
                      </button>
                      <div className="sp-row-meta orange-file-actions">
                        <button
                          type="button"
                          className="orange-file-act orange-file-act--icon orange-file-act--local"
                          aria-label={t("projectFilesView.uploadNewAria")}
                          title={t("projectFilesView.uploadNewTitle")}
                          disabled={remoteBlocked}
                          onClick={() => {
                            if (!projectId) return;
                            void (async () => {
                              const ok = await confirmSyncTransfer({
                                projectId,
                                direction: "push",
                                relPath: rel,
                                isDir: false,
                                label: basename(rel) || rel,
                              });
                              if (ok) await useSyncStore.getState().push(projectId, rel);
                            })();
                          }}
                        >
                          <ArrowUpIcon />
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
          {projectId && project?.remote && (
            <SyncHostOnlyFiles
              projectId={projectId}
              label={project.name ?? projectId}
              remoteBlocked={remoteBlocked}
              syncMap={syncMap}
            />
          )}
        </div>
      )}

      {view === "sessions" && (
        <div className="side-panel-scroll sp-list-view sessions-view" style={{ flex: 1, overflowY: "auto" }}>
          {!remoteBlocked && (
            <div className="sp-toolbar">
              <label
                className="tmux-scope-toggle"
                title={t("projectFilesView.tmuxScopeOff") + t("projectFilesView.tmuxScopeOn")}
              >
                <input
                  type="checkbox"
                  checked={showAllSessions}
                  onChange={(e) => setShowAllSessions(e.target.checked)}
                />
                {t("projectFilesView.allHostSessions")}
              </label>
            </div>
          )}
          {sessionRows.length === 0 ? (
            <p className="sp-note">
              {t(
                remoteBlocked
                  ? "projectFilesView.connectToListSessions"
                  : showAllSessions
                    ? "projectFilesView.noSessionsOnHosts"
                    : "projectFilesView.noSessionsForProject",
              )}
            </p>
          ) : (
            sessionGroups.map(({ hostId, hostLabel, rows: hostRows, kindGroups }) => (
              <section
                className="tmux-machine-group"
                key={hostId}
                aria-label={t("projectFilesView.persistentSessionsOnHostAria", { host: hostLabel })}
              >
                {/* The machine is the group's head, its bulk kills at the end. */}
                <div className="sp-head tmux-machine-head">
                  <span className="tmux-machine-group-name">{hostLabel}</span>
                  <span className="sp-count">{hostRows.length}</span>
                  <UntestedTag id="projectFilesView.8" />
                  <span className="sp-head-end tmux-machine-actions">
                    <button
                      type="button"
                      className="btn-quiet is-danger"
                      title={t("projectFilesView.killClosedSessionsTitle")}
                      aria-label={t("projectFilesView.killClosedSessionsAria", { host: hostLabel })}
                      disabled={!hostRows.some((r) => isClosedSession(hostId, r.session))}
                      onClick={() =>
                        void killHostSessions(
                          hostId,
                          hostLabel,
                          hostRows.filter((r) => isClosedSession(hostId, r.session)),
                          true,
                        )
                      }
                    >
                      {t("projectFilesView.killClosedSessions")}
                    </button>
                    <button
                      type="button"
                      className="btn-quiet is-danger"
                      title={t("projectFilesView.killAllSessionsTitle")}
                      aria-label={t("projectFilesView.killAllSessionsAria", { host: hostLabel })}
                      onClick={() => void killHostSessions(hostId, hostLabel, hostRows, false)}
                    >
                      {t("projectFilesView.killAllSessions")}
                    </button>
                  </span>
                </div>
                {kindGroups.map(({ kind, rows }) => (
                  <div className="tmux-kind-group" key={kind}>
                    <div className="sp-head tmux-kind-head">
                      <span>{t(SESSION_KIND_LABEL[kind])}</span>
                      <span className="sp-count">{rows.length}</span>
                    </div>
                    {rows.map(({ session: s }) => {
                      const ownerKey = sessionOwners.get(`${hostId} ${s.name}`);
                      const owned = ownerKey !== undefined;
                      const current = owned && ownerKey === currentTabKey;
                      return (
                        <div
                          key={`${hostId} ${s.name}`}
                          className={`sp-row sp-row--two orange-file-row${current ? " selected" : ""}`}
                          aria-current={current ? "true" : undefined}
                          onMouseEnter={(e) => handleSessionRowMouseEnter(e, hostId, s.name)}
                          onMouseLeave={handleSessionRowMouseLeave}
                        >
                          <span className="sp-row-state tmux-attached" aria-hidden="true">
                            {s.attached ? <DotIcon /> : <RingIcon />}
                          </span>
                          <span className="sp-row-act" />
                          <button
                            type="button"
                            className="sp-row-main orange-file-name"
                            title={t(
                              owned ? "projectFilesView.revealTabRunning" : "projectFilesView.attachTo",
                              { name: s.name },
                            )}
                            onClick={() => void openSession(hostId, s.name)}
                          >
                            <span className="sp-row-text">
                              <span className="sp-row-name tmux-session-label">{sessionDisplayName(t, s.name)}</span>
                              <span className="sp-row-sub">
                                <span className={`sp-status${s.working ? " sp-status--running" : ""}`}>
                                  {s.working
                                    ? s.currentCommand
                                      ? t("projectFilesView.tooltipWorking", { command: s.currentCommand })
                                      : t("projectFilesView.workingTitle")
                                    : t("projectFilesView.tooltipIdle")}
                                </span>
                                {owned && (
                                  <span className="tmux-session-meta">
                                    {t(current ? "projectFilesView.currentMeta" : "projectFilesView.openMeta")}
                                  </span>
                                )}
                                {current && (
                                  <UntestedTag id="projectFilesView.currentSession" />
                                )}
                              </span>
                            </span>
                          </button>
                          <div className="sp-row-meta orange-file-actions">
                            <button
                              type="button"
                              className="btn-quiet"
                              title={t("projectFilesView.renameSessionTitle")}
                              onClick={() => void renameSession(hostId, s.name)}
                            >
                              {t("projectFilesView.rename")}
                            </button>
                            <button
                              type="button"
                              className="btn-quiet is-danger tmux-kill"
                              title={t("projectFilesView.killSessionTitle")}
                              aria-label={t("projectFilesView.killSessionAria", { name: s.name })}
                              onClick={() => void killSession(hostId, s.name)}
                            >
                              <CloseIcon />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </section>
            ))
          )}
        </div>
      )}
      {sessionTooltip && (() => {
        const statsRow = sessionRows.find(
          (r) => r.hostId === sessionTooltip.hostId && r.session.name === sessionTooltip.name,
        );
        if (!statsRow) return null;
        const s = statsRow.session;
        const owned = sessionOwners.has(`${statsRow.hostId} ${s.name}`);
        // Same side-picking + vertical-shift positioning as FileTree's `.file-tooltip`:
        // opens toward whichever side of the row has more room, and is pulled up if
        // it would otherwise overflow the window's bottom edge.
        const style: React.CSSProperties =
          window.innerWidth - sessionTooltip.rect.right > sessionTooltip.rect.left
            ? { left: sessionTooltip.rect.right + 8, top: sessionTooltip.rect.top - sessionTooltipShift }
            : { right: window.innerWidth - sessionTooltip.rect.left + 8, top: sessionTooltip.rect.top - sessionTooltipShift };
        return createPortal(
          <div ref={sessionTooltipRef} className="file-tooltip" style={style}>
            <div className="file-tooltip-name">
              {s.name}
              <UntestedTag id="projectFilesView.5" />
            </div>
            <div>
              <span className="file-tooltip-label">{t("projectFilesView.tooltipHost")}</span>
              {statsRow.hostLabel}
            </div>
            <div>
              <span className="file-tooltip-label">{t("projectFilesView.tooltipStatus")}</span>
              {s.working
                ? t("projectFilesView.tooltipWorking", { command: s.currentCommand })
                : t("projectFilesView.tooltipIdle")}
            </div>
            <div>
              <span className="file-tooltip-label">{t("projectFilesView.tooltipUptime")}</span>
              {t("projectFilesView.tooltipSince", {
                duration: relativeDuration(s.created),
                when: absoluteTime(s.created),
              })}
            </div>
            <div>
              <span className="file-tooltip-label">
                {t(s.working ? "projectFilesView.tooltipActive" : "projectFilesView.tooltipIdleFor")}
              </span>
              {s.working ? t("projectFilesView.tooltipNow") : relativeDuration(s.activity)}
            </div>
            <div>
              <span className="file-tooltip-label">{t("projectFilesView.tooltipWindows")}</span>
              {s.windows}
            </div>
            <div>
              <span className="file-tooltip-label">{t("projectFilesView.tooltipAttached")}</span>
              {t(s.attached ? "common.yes" : "common.no")}
            </div>
            <div>
              <span className="file-tooltip-label">{t("projectFilesView.tooltipOpenInTab")}</span>
              {t(owned ? "common.yes" : "common.no")}
            </div>
          </div>,
          document.body,
        );
      })()}

      {view === "jobs" && (
        <div className="side-panel-scroll sp-list-view jobs-view" style={{ flex: 1, overflowY: "auto" }}>
          <div className="sp-toolbar">
            <UntestedTag id="projectFilesView.6" />
            {wsRows.length > 0 && project?.hpc?.logs_dir && (
              <span className="sp-toolbar-end">
                <button
                  type="button"
                  className="toolbar-btn toolbar-btn--sm"
                  title={t("projectFilesView.pullLogsTitle", { dir: project.hpc.logs_dir })}
                  onClick={() => void pullProjectLogs()}
                >
                  <ArrowDownIcon /> {t("projectFilesView.pullLogs")}
                </button>
              </span>
            )}
          </div>
          {/* The queue first: it is what moves (polled every 7 s); the
              workspaces below change in days. */}
          <div className="sp-head jobs-head">
            <span>{t("projectFilesView.jobsQueue")}</span>
            {jobRows.length > 0 && (
              <span className="sp-head-meta">
                {t("projectFilesView.jobsQueueMeta", {
                  running: jobRows.filter((j) => j.state === "RUNNING").length,
                  pending: jobRows.filter((j) => j.state === "PENDING").length,
                })}
              </span>
            )}
          </div>
          {jobRows.length === 0 ? (
            <p className="sp-note">
              {t(
                remoteBlocked
                  ? "projectFilesView.connectToListJobs"
                  : "projectFilesView.noQueuedJobs",
              )}
            </p>
          ) : (
            jobRows.map((j) => {
              const code = SLURM_STATE_CODE[j.state] ?? j.state.slice(0, 2);
              const color = j.state === "RUNNING" ? "var(--success)"
                : j.state === "PENDING" ? "var(--warning)"
                : j.state === "FAILED" ? "var(--danger)"
                : undefined;
              return (
                <div key={j.id} className="sp-row sp-row--two orange-file-row" title={`${j.id} ${j.name}`}>
                  <span className="sp-row-state">
                    <span className="sp-chip jobs-state-chip" title={j.state} style={color ? { color } : undefined}>{code}</span>
                  </span>
                  <span className="sp-row-act">
                    <button
                      type="button"
                      className="btn-quiet jobs-icon-btn"
                      title={t("projectFilesView.watchJobTitle", { id: j.id })}
                      aria-label={t("projectFilesView.watch")}
                      onClick={() => void watchJob(j.id, j.name)}
                    >
                      <EyeIcon />
                    </button>
                  </span>
                  <button
                    type="button"
                    className="sp-row-main orange-file-name"
                    title={t("projectFilesView.watchJobTitle", { id: j.id })}
                    onClick={() => void watchJob(j.id, j.name)}
                  >
                    <span className="sp-row-text">
                      <span className="sp-row-name">{j.name || j.id}</span>
                      <span className="sp-row-sub">
                        {j.id} · {j.state}
                        {j.nodes ? ` · ${j.nodes} node${j.nodes === "1" ? "" : "s"}` : ""}
                        {j.reason && j.reason !== "(None)" ? ` · ${j.reason}` : ""}
                      </span>
                    </span>
                  </button>
                  <span className="sp-row-meta">
                    {j.time}
                    <button
                      type="button"
                      className="btn-quiet is-danger jobs-icon-btn"
                      title={t("projectFilesView.cancelJobTitle")}
                      aria-label={t("projectFilesView.cancelJobAria", { id: j.id })}
                      onClick={() => void cancelJob(j.id, j.name)}
                    >
                      <CloseIcon />
                    </button>
                  </span>
                </div>
              );
            })
          )}
          {wsRows.length > 0 && (
            <>
              <div className="sp-head jobs-head">
                <span>{t("projectFilesView.workspacesNote")}</span>
              </div>
              {wsRows.map((ws) => {
                const here = projectWs !== undefined && sameWorkspace(projectWs, ws);
                const sub = [here ? t("projectFilesView.thisProject") : "", ws.filesystem ?? ""].filter(Boolean).join(" · ");
                return (
                  <div key={`${ws.filesystem ?? ""}/${ws.id}/${ws.path}`} className={`sp-row${sub ? " sp-row--two" : ""} orange-file-row`} title={ws.path}>
                    <span className="sp-row-state jobs-ws-here" aria-hidden="true">{here ? <DotIcon /> : <RingIcon />}</span>
                    <span className="sp-row-act" />
                    <span className="sp-row-main">
                      <span className="sp-row-text">
                        <span className="sp-row-name">{ws.id}</span>
                        {sub && <span className="sp-row-sub">{sub}</span>}
                      </span>
                    </span>
                    <span className="sp-row-meta">
                      <span className={`hpc-ws-remaining tone-${expiryTone(ws)}`}>{remainingLabel(ws)}</span>
                      {!here && project?.remote && (
                        <button
                          type="button"
                          className="btn-quiet"
                          disabled={wsBusy}
                          title={t("projectFilesView.moveHereTitle")}
                          onClick={() => void moveProjectTo(ws)}
                        >
                          {t("projectFilesView.moveHere")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-quiet"
                        title={t("projectFilesView.extendWorkspaceTitle")}
                        onClick={() => void extendWs(ws)}
                      >
                        {t("projectFilesView.extend")}
                      </button>
                    </span>
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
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
          // it under the tree, every other view renders it at the bottom.
          frameFooter={footer}
          // Right-click → "Open in a new tab": the same file view, on that
          // folder, as a Files (Project) tab in this project's scope.
          onOpenFolderTab={onOpenFolderTab}
          // A closed panel keeps no tree mounted (and so no fs-watch).
          mountTree={mountTree}
          compact={compact}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
          refreshNonce={refreshNonce}
          toolbarActions={railViewSwitcher ? undefined : filesActions}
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

      {view === "windows" && (() => {
        // One app row: its window icon and name, then Close app (a live
        // process) or Remove from list (a row whose process is gone).
        const appRow = (w: (typeof scopedWindows)[number]) => (
          <div key={w.id} className="sp-row sp-row--plain apps-row">
            <span className="sp-row-main" title={w.exec}>
              <span className="apps-row-icon"><WindowIcon /></span>
              <span className="sp-row-name apps-row-name">
                {basename(w.exec) || w.exec}
                {w.file && <span className="apps-row-file"> {basename(w.file)}</span>}
              </span>
            </span>
            <span className="sp-row-meta">
              <button
                type="button"
                className="btn-quiet apps-row-btn"
                onClick={() => closeApp(w.id)}
                title={t(w.pid > 0 ? "projectFilesView.closeAppTitle" : "projectFilesView.untrackTitle")}
                aria-label={t(w.pid > 0 ? "projectFilesView.closeAppTitle" : "projectFilesView.untrackTitle")}
              >
                {w.pid > 0 ? <CloseIcon /> : <MinusIcon />}
              </button>
            </span>
          </div>
        );
        // A desktop that parks splits the list by what a project switch does
        // to each row (`rowStaysVisible`); one that parks nothing, or gives no
        // usable answer, keeps the single list.
        const parks = workspaceCaps?.canPark === true;
        const staying = parks ? scopedWindows.filter((w) => rowStaysVisible(workspaceCaps, w.window_id) === "wayland") : [];
        const hidden = parks ? scopedWindows.filter((w) => rowStaysVisible(workspaceCaps, w.window_id) !== "wayland") : [];
        return (
          <div className="side-panel-scroll sp-list-view apps-view" style={{ flex: 1, overflowY: "auto" }}>
            <div className="sp-toolbar">
              <UntestedTag id="projectFilesView.7" />
            </div>
            {/* A desktop that parks nothing is said once for the list; a
                parking desktop under Wayland says once, under the section of
                the rows it still can't hide (no window id = not an XWayland
                window), why they stay. Linux only: the Windows/macOS backends
                always park, and an older backend or the browser client gives
                no usable answer (null → silence). */}
            {scopedWindows.length > 0 && workspaceCaps?.canPark === false && IS_LINUX && (
              <p className="sp-note">
                {t("projectFilesView.noParkingNote")} <UntestedTag id="projectFilesView.noParkingNote" />
              </p>
            )}
            {scopedWindows.length === 0 ? (
              <p className="sp-note">{t("projectFilesView.noOpenedWindows")}</p>
            ) : parks ? (
              <>
                {hidden.length > 0 && (
                  <section className="apps-section" data-section="hidden">
                    <div className="sp-head">
                      <span>{t("projectFilesView.appsHiddenOnSwitch")}</span>
                      <span className="sp-head-end">{hidden.length}</span>
                    </div>
                    {hidden.map(appRow)}
                  </section>
                )}
                {staying.length > 0 && (
                  <section className="apps-section" data-section="staying">
                    <div className="sp-head">
                      <span>{t("projectFilesView.appsStayOnScreen")}</span>
                      <span className="sp-head-end">{staying.length}</span>
                    </div>
                    <p className="sp-note">
                      {t("projectFilesView.waylandXwaylandOnly")} <UntestedTag id="projectFilesView.waylandStaysVisible" />
                    </p>
                    {staying.map(appRow)}
                  </section>
                )}
              </>
            ) : (
              scopedWindows.map(appRow)
            )}
          </div>
        );
      })()}
      {view !== "files" && footer}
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
