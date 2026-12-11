import { lazy, memo, Suspense, type ReactNode } from "react";
import { TerminalView } from "../terminal/TerminalView";
import { FileBrowser } from "../files/FileBrowser";
import { ProjectFilesTab } from "../files/ProjectFilesTab";
import { EmbedPane } from "../embed/EmbedPane";
import { FileViewerPane } from "../embed/FileViewerPane";
import { RemotePaneHold } from "../projects/RemotePaneHold";
import { HostSessionHold } from "./HostSessionHold";
import { RuntimeGate } from "./RuntimeGate";
import { TabCloseGuard } from "./TabCloseGuard";
import { tabTerminalSpawn } from "../../lib/terminal/terminalSpawn";
import { LoginTabPasteBar } from "../projects/CredentialPasteBar";

// Code-split (perf plan §6): the terminal, the Files tabs and the file viewer
// are what nearly every window shows at launch, so they stay in the startup
// chunk. Every other pane kind is fetched the first time a tab of that kind
// mounts (an in-process asset read; the frontend is embedded), so a window
// that never opens a calendar, browser, printer, monitor, skills or prompt-chart
// tab never parses their module graphs — nor does a popout, which shares this
// switch. Their other importers (the calendar overlay, the schedules view's
// chart, the stats recap's traffic card, the global machine monitor) are split
// the same way, or the chunk would be pulled back into startup through them.
const ProjectBlobPane = lazy(() =>
  import("../common/ProjectBlobPane").then((m) => ({ default: m.ProjectBlobPane })),
);
const NetworkTrafficPane = lazy(() =>
  import("../monitoring/NetworkTrafficPane").then((m) => ({ default: m.NetworkTrafficPane })),
);
const SystemMonitorPane = lazy(() =>
  import("../monitoring/SystemMonitorPane").then((m) => ({ default: m.SystemMonitorPane })),
);
const DiskUsagePane = lazy(() =>
  import("../monitoring/DiskUsagePane").then((m) => ({ default: m.DiskUsagePane })),
);
const CalendarPane = lazy(() =>
  import("../calendar/CalendarPane").then((m) => ({ default: m.CalendarPane })),
);
const BrowserPane = lazy(() =>
  import("../browser/BrowserPane").then((m) => ({ default: m.BrowserPane })),
);
const PrintManagerPane = lazy(() =>
  import("../printing/PrintManagerPane").then((m) => ({ default: m.PrintManagerPane })),
);
const SkillsLibraryTab = lazy(() =>
  import("../skills/SkillsLibraryTab").then((m) => ({ default: m.SkillsLibraryTab })),
);
const PromptChartTab = lazy(() =>
  import("../agents/PromptChartTab").then((m) => ({ default: m.PromptChartTab })),
);

/**
 * The boundary around a split pane while its chunk loads. It sits INSIDE the
 * host's `.center-pane` box (CenterPanel / DetachedCenterPanel / the root
 * overlay), which is what carries the steering, drag-ghost and focus hooks
 * (`data-scope-key`, `data-tab-key`, `onMouseDownCapture`) — so those work on
 * the loading pane too. The placeholder only fills the box (`.pane-loading`)
 * so the pane does not collapse for the frame or two the fetch takes.
 */
function LazyPane({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="pane-loading" aria-busy="true" />}>{children}</Suspense>
  );
}
import { PaneTabContext } from "./paneTabContext";
import type { TabEntry } from "../../stores/tabs";
import { projectIdOfScope } from "../../lib/terminal/ptyId";

/**
 * The single per-tab `kind → pane` render switch, shared by the main window
 * (`CenterPanel`) and every detached popout (`DetachedCenterPanel`). Both windows
 * are separate React roots in separate JS heaps, so this used to be TWO
 * hand-maintained switches that silently drifted — a new pane kind or prop added
 * to one was routinely forgotten in the other (that is the whole class of "works
 * in the main window, dead in a popout" bugs). Keeping it here means a new pane
 * kind or prop lands in both windows at once.
 *
 * Everything that GENUINELY differs between the two windows is lifted into a
 * prop the HOST computes, because a popout is inert to the `projects`/`tabs`
 * stores and can't derive it:
 *  - `attachOnly` — a popout's terminals attach to the main window's PTY, never
 *    spawn (so all the terminal spawn inputs below are cosmetic there).
 *  - (There used to be an `ownsTabs` here, gating whether a pane could retitle
 *    its tab or open new ones: a popout ran on a streamed copy with no write
 *    channel back. Group B #231/#239 built that channel — a popout's tabs-store
 *    writes are forwarded to the main window by the seam in
 *    `stores/detachedContext` — so every window may now write tab state, and the
 *    props below are passed unconditionally. Without it a popped-out editor lost
 *    its scroll, zoom and Python breakpoints at every relaunch, a popped-out
 *    Files tab forgot the folder it was browsing, and a popped-out browser tab
 *    forgot its title and address.)
 *  - `filesProjectDir` / `terminalCwd` / `sandbox` / `holdRemoteTerminal` /
 *    `onConnect` — all resolved from the projects store, which the popout lacks.
 *
 * Values that are computed IDENTICALLY from the tab alone in both windows
 * (`projectId` from the scope, `localOnly`, `zoomable`) are derived here rather
 * than threaded as props.
 */
export interface TabPaneProps {
  tab: TabEntry;
  /** The owning scope key ("root" or a project id). Also names the PTY id. */
  scope: string;
  /** Laid out on screen (its group's active tab, and not hidden by fullscreen). */
  visible: boolean;
  /** The one visible pane that owns keyboard focus in this OS window. */
  focused: boolean;
  /** The group this pane sits in (viewer scroll-sync). Undefined in a popout. */
  groupId?: string;
  /** Popout: attach to the main window's PTY instead of spawning one. */
  attachOnly?: boolean;
  /** Open the connect dialog (network pane + a held remote terminal). */
  onConnect?: () => void;
  /** A remote terminal whose SSH pool is down — hold rather than spawn. Also
   *  set for a host-pinned project's Files tab, which has no mirror to browse
   *  offline. */
  holdRemoteTerminal?: boolean;
  /** The held terminal's host label (only read when `holdRemoteTerminal`). */
  remoteHost?: string;
  /** The Files-tab browse dir (mirror-swapped while a remote is disconnected). */
  filesProjectDir: string;
  /** The terminal's cwd (the mirror path for a local-on-remote tab). */
  terminalCwd: string;
  /** Run this (agent/shell) tab inside the project's session container. */
  sandbox?: boolean;
  /** The stable tmux session name to spawn-or-attach this remote shell/script tab
   *  into (TODO #85), or undefined when the tab doesn't run persistently. */
  tmuxSession?: string;
  /** The owning project lives only on its host (`isHostPinned`: a VM or a
   *  remote-only project), so tab locality is pinned to it (agents-default-local
   *  is exactly the escape those forbid). Every host passes it, attach-only
   *  ones too: it decides where the pane's Chat reads the conversation. */
  hostPinned?: boolean;
  /** A terminal pane shows its Reader always, with no toggle (the Tabby
   *  overlay's chats; see `TerminalView.readerAlways`). */
  readerAlways?: boolean;
  /** With `readerAlways`, the CLI's own screen instead (`TerminalView.readerHidden`). */
  readerHidden?: boolean;
}

function TabPaneImpl({
  tab,
  scope,
  visible,
  focused,
  groupId,
  attachOnly = false,
  onConnect,
  holdRemoteTerminal = false,
  remoteHost = "",
  filesProjectDir,
  terminalCwd,
  sandbox = false,
  tmuxSession,
  hostPinned = false,
  readerAlways = false,
  readerHidden = false,
}: TabPaneProps) {
  // Identical in both windows: null for the root scope, else the scope id.
  const projectId = projectIdOfScope(scope);

  switch (tab.kind) {
    case "projects3d":
      // `visible` stops the 3D rAF loop while the root scope is backgrounded.
      return (
        <LazyPane>
          <ProjectBlobPane visible={visible} />
        </LazyPane>
      );
    case "calendar":
      return (
        <LazyPane>
          <CalendarPane visible={visible} />
        </LazyPane>
      );
    case "browser":
      // Reader mode is ordinary DOM (a sanitized page in a script-less iframe),
      // so this pane needs none of the native-view plumbing Plan A anticipated —
      // no bounds, no visibility sync, no suppression.
      return (
        <LazyPane>
          <BrowserPane tab={tab} scope={scope} visible={visible} />
        </LazyPane>
      );
    case "printing":
      // Printers belong to the machine, so — like the calendar pane — this one
      // takes no project props at all. `visible` is not cosmetic here: it arms
      // the queue poll, so a background print tab shells out to nothing.
      return (
        <LazyPane>
          <PrintManagerPane visible={visible} />
        </LazyPane>
      );
    case "network":
      // `projectId`, not `scope`: a root tab is the machine's own traffic, and
      // the pane's whole remote half (host tabs, SSH link, usage totals) hangs
      // off there being a project — the same `null` the monitor below takes.
      return (
        <LazyPane>
          <NetworkTrafficPane projectId={projectId} visible={visible} onConnect={onConnect} />
        </LazyPane>
      );
    case "monitor":
      return (
        <LazyPane>
          <SystemMonitorPane projectId={projectId} visible={visible} />
        </LazyPane>
      );
    case "diskusage":
      return (
        <LazyPane>
          <DiskUsagePane
            projectId={projectId}
            projectCwd={tab.cwd}
            tabKey={tab.key}
            visible={visible}
          />
        </LazyPane>
      );
    case "skillslibrary":
      // Same thin-host shape as ProjectFilesTab: resolves its own project from
      // `scope` rather than taking a prop, since a popout has no `filesProjectDir`
      // to hand it either.
      return (
        <LazyPane>
          <SkillsLibraryTab scope={scope} cwd={tab.cwd} visible={visible} />
        </LazyPane>
      );
    case "promptchart":
      // Reads the scope's own agent tabs from the store, so it needs nothing a
      // popout could not hand it either. `visible` gates the clock tick.
      return (
        <LazyPane>
          <PromptChartTab scope={scope} visible={visible} />
        </LazyPane>
      );
    case "files":
      if (holdRemoteTerminal) {
        return <RemotePaneHold host={remoteHost} onConnect={onConnect ?? (() => {})} />;
      }
      return <FileBrowser projectDir={filesProjectDir} projectId={projectId} active={visible} />;
    // The two kinds that hold an editable file viewer: their close guard asks
    // before a close drops an unsaved buffer (`lib/tabs/tabCloseGuard`).
    case "projectfiles":
      return (
        <TabCloseGuard scope={scope} tabKey={tab.key}>
        <ProjectFilesTab
          scope={scope}
          cwd={tab.cwd}
          tabKey={tab.key}
          canOpenTabs
          // Names the viewer to its own window's Local/Remote memory (per
          // window, unlike everything else here), so a popout's Files tab keeps
          // its side across a remount too.
          viewerId={`tab:${tab.key}`}
          folder={tab.folder}
          visible={visible}
        />
        </TabCloseGuard>
      );
    case "embed":
      return (
        <TabCloseGuard scope={scope} tabKey={tab.key}>
          {tab.viewer ? (
            <FileViewerPane
              viewer={tab.viewer}
              path={tab.embedPath ?? ""}
              projectId={projectId}
              tabKey={tab.key}
              visible={visible}
              groupId={groupId}
            />
          ) : (
            <EmbedPane
              path={tab.embedPath ?? ""}
              exec={tab.embedExec}
              projectId={projectId}
              visible={visible}
            />
          )}
        </TabCloseGuard>
      );
    default: {
      // Remote terminal pane while the pool is down (main window only): show a
      // Connect placeholder rather than mount TerminalView, which would spawn
      // `ssh -tt` and block on the dead pool.
      if (holdRemoteTerminal) {
        return <RemotePaneHold host={remoteHost} onConnect={onConnect ?? (() => {})} />;
      }
      // A restored Host session never auto-resumes: it ran unfenced with the
      // user's full rights, so restarting it is an explicit act.
      if (tab.hostSession && tab.hostSessionPaused && !attachOnly) {
        return <HostSessionHold scope={scope} tabKey={tab.key} />;
      }
      // The tab itself rides along for the pane's prompt strip, Chat and
      // Diffs: a popout's tabs store has no entry to look it up in.
      // The spawn inputs, mapped once (`tabTerminalSpawn`): the pane layer
      // reads the same identity to tell when a sleeping tab must wake.
      const spawn = tabTerminalSpawn(tab, scope, { terminalCwd, sandbox, tmuxSession, hostPinned, attachOnly });
      const gateRuntime = tab.localRuntime ?? spawn.hostRuntime?.runtimeId ?? null;
      const terminal = (
        <TerminalView
          {...spawn}
          visible={visible}
          focused={focused}
          attachOnly={attachOnly}
          readerAlways={readerAlways}
          readerHidden={readerHidden}
        />
      );
      return (
        <PaneTabContext.Provider value={{ scope, tab }}>
        {/* A local-model tab on a saved runtime besides Ollama, or an agent tab
            on its machine's own server, spawns only while that runtime is still saved. */}
        {gateRuntime && !attachOnly ? (
          <RuntimeGate runtimeId={gateRuntime}>{terminal}</RuntimeGate>
        ) : (
          terminal
        )}
        {/* A login tab's "Type it for me" row, when its target has a saved
            credential. After the terminal in the DOM (the pane's first child
            stays its xterm host), drawn above it by `order` in the stylesheet. */}
        {tab.login && <LoginTabPasteBar ptyId={spawn.id} login={tab.login} visible={visible} />}
        </PaneTabContext.Provider>
      );
    }
  }
}

/**
 * Memoized so a `CenterPanel` re-render (e.g. a pane-rect update every frame of a
 * divider drag) skips every pane whose props are unchanged, instead of
 * reconciling every terminal/viewer across every scope. Relies on all props being
 * referentially stable across such re-renders — notably `onConnect`, which the
 * host passes as a per-scope stable callback (never an inline arrow).
 */
export const TabPane = memo(TabPaneImpl);
