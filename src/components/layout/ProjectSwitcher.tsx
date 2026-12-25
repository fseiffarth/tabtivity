import { SkeletonRows } from "../common/SkeletonRows";
import { useHeaderMenu } from "../../hooks/useHeaderMenu";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ProjectPill } from "../projects/ProjectPill";
import { BoxScopeChip } from "../projects/BoxScopeChip";
import { TagFilterPill } from "../projects/TagFilterPill";
import { TagDialogsHost } from "../projects/TagDialogsHost";
import { categoryColor } from "../../lib/theme/categoryColor";
import { BoxMemberChecklist } from "../projects/BoxMemberChecklist";
import { barHiddenReason, setBarSolo, setProjectBarHidden, useBarHidden } from "../../lib/projects/barHidden";
import { dissolveBoxSpec } from "../projects/BoxEditorDialog";
import { BoxEmptyLine } from "../projects/BoxEmptyLine";
import { useBoxNameCheck, useQuickCreateBox } from "../projects/useQuickCreateBox";
import { useDialogs } from "../common/PromptDialogs";
import { usePillDragStore } from "../../stores/drag/pillDrag";
import { ProjectSearch } from "../projects/ProjectSearch";
import type { SettingsPanelKind } from "./SettingsPanel";
import { UntestedTag } from "../common/UntestedTag";
import { useHpcPipelineStore } from "../../stores/remote/hpc/hpcPipeline";
import { useBigFoldersStore } from "../../stores/bigFolders";
import { useProjectsStore } from "../../stores/projects";
import { BOX_SCOPE_PREFIX, defaultBoxName, useBoxMembership, useBoxesStore } from "../../stores/boxes";
import { useBoxEditorStore } from "../../stores/boxEditor";
import { dissolveBox, stripProjects, useBoxSliceStore } from "../../stores/boxSlice";
import { usePillSelectionStore } from "../../stores/drag/pillSelection";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { ROOT_SCOPE, useTabsStore } from "../../stores/tabs";
import { useRootOverlayStore } from "../../stores/rootOverlay";
import { GIT_DOT_TICK_MS, gitDotProbedAt, gitDotsDue, remoteGitDotStep, useGitDirtyStore } from "../../stores/gitDirty";
import { useRemoteStatusStore, type ConnState } from "../../stores/remote/remoteStatus";
import { useAgentFenceMarksStore } from "../../stores/agentFenceMarks";
import { usePhonePresencePoll } from "../../stores/phonePresence";
import { projectStations, useKeyboardSteeringStore } from "../../stores/keyboardSteering";
import { useQuiesce, saverInterval } from "../../stores/power";
import { useFastMode } from "../../lib/agents/fastMode";
import { resolveProjectDirectory, type ProjectBox, type ProjectEntry } from "../../types";
import { isHostPinned } from "../../lib/projectTabHost";
import { boxColor } from "../../lib/theme/boxColor";
import type { HeaderWidthTier } from "../../lib/headerPins";
import { useUiStyle } from "../../hooks/useUiStyle";
import { useT } from "../../lib/i18n";
import { OPEN_PROJECT_DIALOG_EVENT } from "../../lib/projects/projectDialogEvent";
import { foldPills } from "../../lib/projects/pillFold";
import { PillOverflow } from "../projects/PillOverflow";

// Re-exported for tests and any external callers that imported these scaffold
// helpers from ProjectSwitcher before the dialog was extracted (the public
// import surface of this module is intentionally kept stable).
export {
  agentForScaffoldFillMode,
  buildDescriptionFillPrompt,
  buildScaffoldFillPrompt,
  collectScaffoldAgentFills,
} from "../../lib/projects/scaffold";

// Code-split (perf plan §6): Settings (with its sub-panels) and the project
// dialogs are opened by a click and mounted only while open, so their module
// graphs load on first open instead of with every window's startup chunk. The
// fallback is nothing, the same nothing a closed dialog renders; steering's
// settings region waits for the dialog to mount (`placeCursorSoon`).
/** The "+N" pill's width before it has been drawn once (`foldPills`). */
const MORE_PILL_PX = 44;

const SettingsDialog = lazy(() =>
  import("./SettingsPanel").then((m) => ({ default: m.SettingsDialog })),
);
const ProjectDialog = lazy(() =>
  import("../projects/ProjectDialog").then((m) => ({ default: m.ProjectDialog })),
);
const ProjectImportBundleDialog = lazy(() =>
  import("../projects/ProjectImportBundleDialog").then((m) => ({
    default: m.ProjectImportBundleDialog,
  })),
);
const ProjectSetExportDialog = lazy(() =>
  import("../projects/ProjectSetExportDialog").then((m) => ({
    default: m.ProjectSetExportDialog,
  })),
);

/** This bar's entry in the shared header hover-menu id (stores/headerHoverMenu). */
const ADD_MENU_ID = "project-add";

export function ProjectSwitcher({
  open = true,
  widthTier = 0,
}: {
  open?: boolean;
  /** The header's width tier (`HeaderBar` owns it): how many box pills the
   *  leading row may hold (`boxPillBudget`). Wide when omitted. */
  widthTier?: HeaderWidthTier;
}) {
  const t = useT();
  const { confirmAction, dialogs } = useDialogs();
  const projects = useProjectsStore((s) => s.projects);
  const setActive = useProjectsStore((s) => s.setActive);
  const addProject = useProjectsStore((s) => s.addProject);
  const deactivateProject = useProjectsStore((s) => s.deactivateProject);
  const reorderProjects = useProjectsStore((s) => s.reorderProjects);
  const boxes = useBoxesStore((s) => s.boxes);
  const renameBox = useBoxesStore((s) => s.renameBox);
  const addToBox = useBoxesStore((s) => s.addToBox);
  const removeFromBox = useBoxesStore((s) => s.removeFromBox);
  const boxProjects = useBoxesStore((s) => s.boxProjects);
  const membership = useBoxMembership();
  const barHidden = useBarHidden();
  // Box names are validated now (empty, taken, too long): a rename or an
  // Alt-drag grouping the backend refuses says why instead of failing silently.
  const { messageOf } = useBoxNameCheck();
  const toastFailure = (error: unknown) => useProjectsStore.setState({ switchToast: messageOf(error) });
  // A pill dragged inside a box moves in the BOX'S order (the one the side
  // panel's sections share), never in the general strip's behind it. A pill
  // that is not a member (the guest in scope) has no place in that order.
  const reorderInBox = (box: ProjectBox, fromId: string, toId: string) => {
    const order = [...box.member_ids];
    const from = order.indexOf(fromId);
    const to = order.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    order.splice(to, 0, ...order.splice(from, 1));
    void useBoxesStore.getState().reorderBoxMembers(box.id, order).catch(toastFailure);
  };
  // ✕ on a member's pill inside its box: out at once, with one click back in
  // (user decision 2026-11-16). Undo puts the project back where it stood in
  // the box's order, not at the end.
  const removeMemberWithUndo = (project: ProjectEntry, box: ProjectBox) => {
    const order = box.member_ids;
    void removeFromBox(project.id, box.id)
      .then(() => {
        const now = useBoxesStore.getState().boxes.find((b) => b.id === box.id);
        if (!now || now.member_ids.includes(project.id)) return; // refused and reverted
        const text = t("projectSwitcher.removedFromBox", { name: project.name, box: box.name });
        useProjectsStore.setState({
          switchToast: text,
          switchToastAction: {
            text,
            label: t("projectSwitcher.undoRemove"),
            untested: "projectSwitcher.undoRemove",
            run: () =>
              void useBoxesStore
                .getState()
                .addToBox(project.id, box.id)
                .then(() => useBoxesStore.getState().reorderBoxMembers(box.id, order))
                .catch(toastFailure),
          },
        });
      })
      .catch(toastFailure);
  };
  // The "+" menu's New Box row: name it, Enter, you are in (the one create door).
  const { quickCreateBox, dialogs: quickCreateDialogs } = useQuickCreateBox();
  const openHpcWizard = useHpcPipelineStore((s) => s.openWizard);
  // Multi-select (3b): Escape clears the Ctrl/Cmd-click pill selection.
  const anySelected = usePillSelectionStore((s) => s.selected.length > 0);
  useEffect(() => {
    if (!anySelected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") usePillSelectionStore.getState().clear();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anySelected]);
  // The currently-displayed scope is the single source of truth for which pill
  // is highlighted (the box chip keys off it too). Opening a box moves the scope but
  // not `activeId`, so highlighting on `activeId` would leave the previously
  // active project pill stuck-on while a box is open — drive it off scope.
  const scope = useTabsStore((s) => s.scope);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsPanel, setSettingsPanel] = useState<SettingsPanelKind>("main");
  const projectsLoaded = useProjectsStore((s) => s.loaded);
  const [settingsAnchor, setSettingsAnchor] = useState<string | undefined>(undefined);
  const [settingsReveal, setSettingsReveal] = useState<{ path: string[]; open?: boolean } | undefined>(undefined);
  // "clone" is the import dialog opened straight onto its GitHub/GitLab source —
  // the same dialog, so the source can still be switched back inside it.
  const [dialog, setDialog] = useState<"new" | "import" | "clone" | "bundle" | "exportSet" | null>(null);
  // "Export box…" from a box pill's menu: the same export dialog, in box mode.
  const [exportBoxId, setExportBoxId] = useState<string | null>(null);
  const lantern = useUiStyle() === "lantern";
  const addMenu = useHeaderMenu(ADD_MENU_ID);
  const showAddMenu = addMenu.open;
  const closeHeaderMenu = useHeaderHoverMenuStore((s) => s.close);
  const revealAddMenu = () => {
    setShowSettings(false);
    addMenu.reveal();
  };

  useEffect(() => {
    if (!open) {
      closeHeaderMenu(ADD_MENU_ID);
      setShowSettings(false);
      setDialog(null);
    }
  }, [open, closeHeaderMenu]);

  const addNew = (
      <button onClick={() => { closeHeaderMenu(ADD_MENU_ID); setDialog("new"); }}>
        {t("projectSwitcher.newProject")}
      </button>
  );
  const addImport = (
      <button onClick={() => { closeHeaderMenu(ADD_MENU_ID); setDialog("import"); }}>
        {t("projectSwitcher.importProject")}
      </button>
  );
  const addClone = (
      <button onClick={() => { closeHeaderMenu(ADD_MENU_ID); setDialog("clone"); }}>
        {t("projectSwitcher.importFromGitHub")}
      </button>
  );
  const addBundle = (
      <button
        className="untested"
        onClick={() => { closeHeaderMenu(ADD_MENU_ID); setDialog("bundle"); }}
        title={t("projectSwitcher.importBundleTitle")}
      >
        {t("projectSwitcher.importBundle")} <UntestedTag id="transfer.import" />
      </button>
  );
  const addExportSet = (
      <button
        className="untested"
        onClick={() => { closeHeaderMenu(ADD_MENU_ID); setDialog("exportSet"); }}
        title={t("projectSwitcher.exportSetTitle")}
      >
        {t("projectSwitcher.exportSet")} <UntestedTag id="transfer.exportSet" />
      </button>
  );
  const addPipeline = (
      <button
        className="untested"
        onClick={() => { closeHeaderMenu(ADD_MENU_ID); openHpcWizard(); }}
      >
        {t("projectSwitcher.hpcPipeline")} <UntestedTag id="projectSwitcher.hpcPipeline" />
      </button>
  );
  const addBox = (
      <button
        className="untested"
        onClick={() => {
          closeHeaderMenu(ADD_MENU_ID);
          void quickCreateBox();
        }}
      >
        {t("projectSwitcher.newBox")} <UntestedTag id="projectSwitcher.newBox" />
      </button>
  );

  const pillsScrollRef = useRef<HTMLDivElement>(null);
  const overflowBtnRef = useRef<HTMLButtonElement>(null);
  /** The pills folded into the "+N" pill (`foldPills`); the strip never scrolls. */
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());

  // Allow other components (e.g. the header's Local Model button) to open the
  // settings dialog on a specific panel via a window event.
  useEffect(() => {
    const onOpenSettings = (e: Event) => {
      // Either a bare panel name, or `{ panel, anchor }` when the caller also
      // wants the main panel scrolled to one of its sections (the Mobile setup
      // guide's "Open Mobile settings").
      const detail = (e as CustomEvent).detail as
        | SettingsPanelKind
        | { panel?: SettingsPanelKind; anchor?: string; reveal?: { path: string[]; open?: boolean } }
        | undefined;
      const named = typeof detail === "string" ? { panel: detail } : detail;
      setSettingsPanel(named?.panel ?? "main");
      setSettingsAnchor(named?.anchor);
      setSettingsReveal(named?.reveal);
      setShowSettings(true);
    };
    // Steering's Escape out of the settings region closes the dialog again.
    const onCloseSettings = () => setShowSettings(false);
    window.addEventListener("app:open-settings", onOpenSettings);
    window.addEventListener("app:close-settings", onCloseSettings);
    return () => {
      window.removeEventListener("app:open-settings", onOpenSettings);
      window.removeEventListener("app:close-settings", onCloseSettings);
    };
  }, []);

  // The intro wizard's New / Import / Clone buttons open the very dialogs the
  // + menu opens — this bar owns them, so they arrive as a window event (the
  // `tabtivity:open-settings` pattern above) rather than a second copy.
  useEffect(() => {
    const onOpenProjectDialog = (e: Event) => {
      const kind = (e as CustomEvent).detail;
      if (kind === "new" || kind === "import" || kind === "clone") {
        closeHeaderMenu(ADD_MENU_ID);
        setDialog(kind);
      }
    };
    window.addEventListener(OPEN_PROJECT_DIALOG_EVENT, onOpenProjectDialog);
    return () => window.removeEventListener(OPEN_PROJECT_DIALOG_EVENT, onOpenProjectDialog);
  }, [closeHeaderMenu]);

  const activeProjects = useMemo(() => {
    return projects
      .filter((p) => p.status !== "inactive")
      .sort((a, b) => a.position - b.position);
    // Keep the actual project objects live. A signature containing only the
    // bucketing fields pinned the old object when a local project finished
    // extending to remote, so ProjectPill never saw `remote` and did not add
    // its connection lamp until an unrelated signature field changed/reload.
    // The same stale-object bug affected any other pill-visible metadata that
    // was not copied into that signature.
  }, [projects]);

  // Per-pill git "dirty" dots: poll every active local project's git state on a
  // shared interval (one loop for all pills, deduped by project id) and store
  // the result in the gitDirty store, where each ProjectPill subscribes to its
  // own entry. Remote (sshfs) projects are skipped — running git over the mount
  // is slow. SidePanel also live-updates the active project's dot on edits.
  const gitDotTargets = useMemo(
    () =>
      activeProjects
        .filter((p) => !p.remote)
        .map((p) => ({ id: p.id, dir: resolveProjectDirectory(p) }))
        .filter((t) => !!t.dir),
    [activeProjects],
  );
  const gitDotSignature = useMemo(
    () => gitDotTargets.map((t) => `${t.id}:${t.dir}`).join("|"),
    [gitDotTargets],
  );
  const quiesce = useQuiesce();
  // Feeds the phone marks on the pills and tabs.
  usePhonePresencePoll();
  // Fast mode withdraws the dots entirely: this is a `git status` per local
  // project every 12–36 s, for projects the user is not currently in, and the dot
  // it feeds is the definition of an aid — the project's own file view says the
  // same thing, on the project being worked in, for free.
  const fastMode = useFastMode();
  // When each project's dot was last probed: the store's map, not effect-local
  // — the effect re-arms on every focus change (`quiesce`), and probing every
  // project on each re-arm made an alt-tab cost one `git status` per open
  // project — and shared with the Files view's `.git`-watcher refresh, so a
  // project whose tree is on screen is probed by its watcher, not this timer.
  useEffect(() => {
    if (gitDotTargets.length === 0 || fastMode) return;
    const refresh = useGitDirtyStore.getState().refresh;
    const tickMs = saverInterval(GIT_DOT_TICK_MS, quiesce);
    // The project on screen (or every member of the open box) keeps the 12 s
    // cadence; the rest are probed every third tick (`gitDotsDue`). Read at each
    // tick, so a switch needs no re-arm.
    const foreground = (): Set<string> => {
      const scope = useTabsStore.getState().scope;
      const box = useBoxesStore.getState().boxes.find((b) => `${BOX_SCOPE_PREFIX}${b.id}` === scope);
      return new Set(box ? box.member_ids : [scope]);
    };
    const run = () => {
      const now = Date.now();
      const due = new Set(
        gitDotsDue(gitDotTargets.map((t) => t.id), foreground(), gitDotProbedAt, now, tickMs),
      );
      for (const t of gitDotTargets) {
        if (!due.has(t.id)) continue;
        void refresh(t.id, t.dir);
      }
    };
    run();
    const id = window.setInterval(run, tickMs);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gitDotSignature, quiesce, fastMode]);

  // A remote project's dot follows its SSH lamp instead (`remoteGitDotStep`):
  // the timer above never probes a remote tree, and the Files view stops
  // reading one once the pool is down, so a dropped VPN used to leave the pill
  // painting its last reading for a tree nobody could reach.
  const remoteDotTargets = useMemo(
    () =>
      activeProjects
        .filter((p) => !!p.remote)
        .map((p) => ({ id: p.id, dir: resolveProjectDirectory(p) }))
        .filter((t) => !!t.dir),
    [activeProjects],
  );
  const remoteDotSignature = useRemoteStatusStore((s) =>
    remoteDotTargets.map((t) => `${t.id}:${t.dir}:${s.byProject[t.id]?.ssh ?? "off"}`).join("|"),
  );
  const remoteDotSsh = useRef(new Map<string, ConnState>());
  useEffect(() => {
    const byProject = useRemoteStatusStore.getState().byProject;
    const dots = useGitDirtyStore.getState();
    const seen = remoteDotSsh.current;
    // A project closed and reopened starts over, so its first connect probes.
    for (const id of seen.keys()) {
      if (!remoteDotTargets.some((t) => t.id === id)) seen.delete(id);
    }
    for (const t of remoteDotTargets) {
      const ssh = byProject[t.id]?.ssh ?? "off";
      const step = remoteGitDotStep(seen.get(t.id), ssh);
      seen.set(t.id, ssh);
      if (step === "unknown") dots.set(t.id, "unknown");
      // Fast mode withdraws the dots' probes, as for the timer above.
      else if (step === "probe" && !fastMode) void dots.refresh(t.id, t.dir);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteDotSignature, fastMode]);

  // Per-pill agent-fence markers: one `agent_fence_marks` call for every local
  // pill. Remote (and VM) projects are left out — their agents run on the far
  // host, where the local fence means nothing. Unlike the git dots this stays
  // on in fast mode: it is a warning about what agents can reach, not an aid.
  const fenceMarkSignature = useMemo(
    () =>
      activeProjects
        .filter((p) => !p.remote)
        .map((p) => p.id)
        .join("|"),
    [activeProjects],
  );
  useEffect(() => {
    if (!fenceMarkSignature) return;
    const ids = fenceMarkSignature.split("|");
    const refresh = useAgentFenceMarksStore.getState().refresh;
    const run = () => void refresh(ids);
    run();
    const id = window.setInterval(run, saverInterval(15000, quiesce));
    return () => window.clearInterval(id);
  }, [fenceMarkSignature, quiesce]);

  // Which box's slice the strip is showing (`null` = every active project) lives
  // in `stores/boxSlice`, so the ✕, the palette and the search can reach it too;
  // the effects that keep it in step with the scope and the boxes stay here.
  const boxFilter = useBoxSliceStore((s) => s.sliceBoxId);
  const selectBox = useBoxSliceStore((s) => s.selectBox);
  const leaveBox = useBoxSliceStore((s) => s.leaveBox);
  const enterBox = useBoxSliceStore((s) => s.enterBox);
  // The tag filter: a view over the strip (every project, or the slice), not a
  // scope. A tag no project carries any more takes its filter with it.
  const sliceTag = useBoxSliceStore((s) => s.sliceTag);
  useEffect(() => {
    useBoxSliceStore.getState().dropTagIfGone(projects);
  }, [projects, sliceTag]);

  // Entering a box scope by any other door (the search popover, a restored
  // scope at launch, a popout's stream) selects its slice. One-way: leaving the
  // scope does NOT clear it, which is exactly what keeps the strip still while
  // its projects are being visited.
  useEffect(() => {
    useBoxSliceStore.getState().followScope(scope);
  }, [scope]);

  // A dissolved box takes its slice with it, or the strip would stay filtered
  // by something no menu can select any more.
  useEffect(() => {
    useBoxSliceStore.getState().dropIfGone(boxes.map((b) => b.id));
  }, [boxes, boxFilter]);

  // Membership mode follows the selected slice rather than the current tab
  // scope. Opening a member changes `scope`, but the + and × controls must keep
  // editing the Box the strip is still showing.
  const currentBox = useMemo(
    () => (boxFilter ? boxes.find((b) => b.id === boxFilter) ?? null : null),
    [boxes, boxFilter],
  );
  const currentBoxMemberIds = useMemo(
    () => new Set(currentBox?.member_ids ?? []),
    [currentBox],
  );

  // Where the UNSLICED strip last stood. A slice is a detour the scope takes
  // with it (`openBox` enters the box), so leaving it by "All projects" has to
  // hand the scope back (`boxSlice.selectBox(null)`) — otherwise the strip says
  // "every project" while the tabs below are still the box's and not one pill
  // on the row is lit.
  useEffect(() => {
    useBoxSliceStore.getState().noteScope(scope);
  }, [boxFilter, scope]);

  // The built-in root scope, picked from the same chip as the boxes.
  // Root is no longer a place to switch to: it opens as the root console over
  // whatever is on screen (`stores/rootOverlay`), so picking it costs neither
  // the project in scope nor the slice. With no project open the root scope is
  // still what the center shows — the overlay simply floats over it.
  const selectRoot = () => {
    useRootOverlayStore.getState().show();
  };

  // The pills the strip renders. A slice shows its box's members — plus the
  // project currently in scope even when it is not one, since a strip that
  // hides the project you are working in is a strip that has lost you.
  // Members show REGARDLESS of status: a member closed in the general strip is
  // still open inside its box (openBox restored its tabs box-locally), so the
  // slice keeps its pill while the general strip — activeProjects — does not.
  // The unsliced strip leaves out what the user hid from it, one by one or a
  // whole box's members (`lib/projects/barHidden`) — except the project in
  // scope, for the same reason a slice keeps it. A slice ignores the lists:
  // looking into a box is where its hidden members are still found.
  // Hide mode (`bar_solo`) leaves only the project in scope, the rest in the
  // dropdown's hidden list, so following the scope keeps one pill on the row.
  const barHiddenSplit = useMemo(() => {
    const shown: ProjectEntry[] = [];
    const own: ProjectEntry[] = [];
    const others: ProjectEntry[] = [];
    const byBox = new Map<string, ProjectEntry[]>();
    for (const p of activeProjects) {
      const why = p.id === scope ? null : barHiddenReason(p.id, membership.get(p.id), barHidden);
      if (!why) shown.push(p);
      else if (why.kind === "project") own.push(p);
      else if (why.kind === "solo") others.push(p);
      else byBox.set(why.boxId, [...(byBox.get(why.boxId) ?? []), p]);
    }
    const groups = boxes
      .filter((b) => byBox.has(b.id))
      .sort((a, b) => a.position - b.position)
      .map((box) => ({ box, members: byBox.get(box.id) ?? [] }));
    return { shown, own, others, groups };
  }, [activeProjects, barHidden, boxes, membership, scope]);
  const aliveProjectIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const aliveBoxIds = useMemo(() => new Set(boxes.map((b) => b.id)), [boxes]);

  // A tag filter, like a slice, ignores the hidden lists: looking into a tag
  // is where its hidden projects are found.
  const visibleProjects = useMemo<ProjectEntry[]>(() => {
    if (sliceTag) return stripProjects(projects, currentBox, scope, sliceTag);
    if (!currentBox) return barHiddenSplit.shown;
    return stripProjects(projects, currentBox, scope);
  }, [barHiddenSplit, currentBox, projects, scope, sliceTag]);

  // On steering's projects level, every pill wears its station number
  // (the digit that jumps there — 1 is the root pill). Numbered from the SAME
  // ring the digit handler and cycleProject walk (projectStations), so badge
  // and jump can never disagree. On tabs and panes, digits open agent tabs,
  // so project station badges must disappear. Only the first nine stations
  // get a digit. A slice narrows the ring to the pills it shows (inactive
  // members included), so the badges count the visible strip.
  const steeringOnProjects = useKeyboardSteeringStore((s) => s.active && s.level === "projects");
  const stationById = useMemo(() => {
    if (!steeringOnProjects) return null;
    const m = new Map<string, number>();
    projectStations().forEach((id, i) => {
      if (id && i < 9) m.set(id, i + 1);
    });
    return m;
    // `visibleProjects` re-mints the map when the strip (projects, slice,
    // scope) changes; projectStations reads the stores imperatively, which the
    // linter cannot see.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steeringOnProjects, visibleProjects]);

  // Pointer-driven pill reorder (stores/drag/pillDrag): every OTHER visible project
  // pill "parts" to open the dragged one's landing slot — a `shiftPx` per id,
  // computed here (not in each pill) since it needs the FULL rendered order.
  // Mirrors MachinesIndicator's row-parting FLIP math, generalized to width:
  // removing an item of the dragged pill's own width from the strip and
  // reinserting it elsewhere shifts every OTHER pill between the old and new
  // slot by exactly that width, regardless of their own widths — so idx
  // (this pill's index in the full project-only list) vs. fromIdx (the
  // dragged pill's) and overIndex (the without-self landing index the drag
  // gesture computed) alone decide the shift; a box-assign or Alt-group
  // target suppresses it entirely (nothing will actually move).
  const pillDrag = usePillDragStore((s) => s.drag);
  const pillShifts = useMemo(() => {
    const shifts = new Map<string, number>();
    if (!pillDrag || pillDrag.overBoxId || pillDrag.groupTargetId) return shifts;
    const fromIdx = visibleProjects.findIndex((p) => p.id === pillDrag.id);
    if (fromIdx < 0) return shifts;
    visibleProjects.forEach((p, idx) => {
      if (idx === fromIdx) return;
      const shift =
        idx > fromIdx && idx <= pillDrag.overIndex
          ? -pillDrag.width
          : idx < fromIdx && idx >= pillDrag.overIndex
            ? pillDrag.width
            : 0;
      if (shift) shifts.set(p.id, shift);
    });
    return shifts;
  }, [pillDrag, visibleProjects]);

  // Signature of what the strip renders, so the overflow/edge-fade effect
  // re-runs when the slice changes and not just on a count change (S3) —
  // switching between two same-sized boxes is exactly that case.
  const bucketSignature = useMemo(
    () => `${boxFilter ?? ""}|${visibleProjects.map((p) => p.id).join(",")}`,
    [boxFilter, visibleProjects],
  );

  // Fold what does not fit into the "+N" pill (`foldPills`): measure every
  // pill (a folded one keeps its size, laid out out of sight at the strip's
  // start), the strip's width and the "+N" pill, and fold from the right end,
  // never the current project. Re-checks when the strip or any pill resizes
  // and when the slice changes. In jsdom nothing has a width, so nothing folds.
  const activeOnStrip = visibleProjects.some((p) => p.id === scope) ? scope : null;
  useEffect(() => {
    const el = pillsScrollRef.current;
    if (!el) return;
    const update = () => {
      const pills = Array.from(el.children).filter(
        (child): child is HTMLElement => child instanceof HTMLElement && !!child.dataset.pillId,
      );
      // A name past the pill's width cap fades out (top-bar.css); CSS cannot
      // tell a clipped name from one that just fits, so the measure marks it.
      for (const pill of pills) {
        const label = pill.querySelector<HTMLElement>(".project-pill-label");
        label?.toggleAttribute("data-clipped", label.scrollWidth > label.clientWidth + 1);
      }
      const next = foldPills({
        ids: pills.map((pill) => pill.dataset.pillId!),
        widths: pills.map((pill) => pill.offsetWidth),
        activeId: activeOnStrip,
        available: el.clientWidth,
        gap: parseFloat(getComputedStyle(el).columnGap) || 0,
        moreWidth: overflowBtnRef.current?.offsetWidth || MORE_PILL_PX,
      });
      setFolded((prev) => (prev.size === next.size && [...next].every((id) => prev.has(id)) ? prev : next));
      // `overflow: hidden` still scrolls for a focused child; the strip never does.
      el.scrollLeft = 0;
    };
    el.addEventListener("scroll", update, { passive: true });
    update();
    if (typeof ResizeObserver === "undefined") return () => el.removeEventListener("scroll", update);
    const ro = new ResizeObserver(update);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    // A pill added later (a project opened) is watched as well.
    const mo =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            for (const r of records) {
              r.addedNodes.forEach((n) => n instanceof Element && ro.observe(n));
              r.removedNodes.forEach((n) => n instanceof Element && ro.unobserve(n));
            }
            update();
          });
    mo?.observe(el, { childList: true });
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
      mo?.disconnect();
    };
    // Re-run when the rendered bucket shape changes (count alone misses a
    // box ⇄ ungrouped regroup that keeps the same active-pill count) (S3).
  }, [bucketSignature, activeOnStrip]);
  const foldedProjects = useMemo(
    () => visibleProjects.filter((p) => folded.has(p.id)),
    [visibleProjects, folded],
  );

  // Alt-drop one pill onto another: spin up a fresh box holding both projects
  // (phone-style "drag onto" grouping). Additive — neither project leaves any
  // box it was already in. The box takes the next free "Box N" and its pill goes
  // straight into rename, so a gesture with no name prompt still ends named.
  const groupProjects = async (fromId: string, toId: string) => {
    if (fromId === toId) return;
    // Box names are unique now, so a second "New Box" would be refused: take the
    // next free "Box N" (the user renames it via its pill).
    const name = defaultBoxName(useBoxesStore.getState().boxes, (n) => t("boxName.default", { n }));
    try {
      const created = await boxProjects([toId, fromId], { name });
      if (!created) return;
      // In the box (its pill is then on the row), with the pill's name field
      // open: `selectBox` sets the slice before it awaits, so the field mounts
      // on a pill that stands there.
      const entered = selectBox(created.id);
      useBoxEditorStore.getState().startRename(created.id);
      await entered;
    } catch (error) {
      toastFailure(error);
    }
  };

  // Empty pill-strip space doubles as a window-drag handle: pressing the bare
  // strip (where no project pills are) starts a native window move, so the
  // project bar behaves like titlebar dead-space. Pills/boxes are nested
  // children, so a press on one lands on it (target !== currentTarget) and is
  // left alone. Bypasses the header's `.no-drag` by dragging directly. (#dnd)
  const startWindowDrag = (e: React.MouseEvent) => {
    // `button` (singular, 0 = left), not `buttons`: WebKitGTK reports
    // `buttons === 0` on the opening mousedown, which swallowed the drag on Linux.
    if (e.button !== 0) return;
    if (e.target !== e.currentTarget) return;
    getCurrentWindow().startDragging().catch(() => {});
  };


  /**
   * Add a just-created/imported project and, for a **remote** one, ask about its
   * giant folders once. An import in particular can register a folder holding a
   * `.venv`, a `node_modules` or a data drop, and byte-sync does not read
   * `.gitignore` — so without this the first sync pass is the moment the user
   * finds out. The prompt handles the not-yet-connected case itself (it walks
   * the local side and fills in the host column when the pool comes up).
   */
  const addAndAudit = async (project: ProjectEntry) => {
    await addProject(project);
    // The big-folder ask is about what to sync into the mirror: a project pinned
    // to its host (remote-only or VM) has none.
    if (project.remote && !isHostPinned(project)) useBigFoldersStore.getState().openOnce(project.id);
  };

  return (
    <>
      {showSettings && createPortal(
        <Suspense fallback={null}>
          <SettingsDialog
            onClose={() => setShowSettings(false)}
            initialPanel={settingsPanel}
            initialAnchor={settingsAnchor}
            initialReveal={settingsReveal}
          />
        </Suspense>,
        document.body,
      )}

      {dialog === "new" && createPortal(
        <Suspense fallback={null}>
          <ProjectDialog
            kind="new"
            onClose={() => setDialog(null)}
            onProject={(project) => void addAndAudit(project)}
          />
        </Suspense>,
        document.body,
      )}
      {(dialog === "import" || dialog === "clone") && createPortal(
        <Suspense fallback={null}>
          <ProjectDialog
            kind="import"
            initialImportSource={dialog === "clone" ? "git" : "folder"}
            onClose={() => setDialog(null)}
            onProject={(project) => void addAndAudit(project)}
          />
        </Suspense>,
        document.body,
      )}
      {dialog === "bundle" && (
        <Suspense fallback={null}>
          <ProjectImportBundleDialog
            onClose={() => setDialog(null)}
            onProject={(project) => void addAndAudit(project)}
          />
        </Suspense>
      )}
      {dialog === "exportSet" && (
        <Suspense fallback={null}>
          <ProjectSetExportDialog onClose={() => setDialog(null)} />
        </Suspense>
      )}
      {exportBoxId && (
        <Suspense fallback={null}>
          <ProjectSetExportDialog boxId={exportBoxId} onClose={() => setExportBoxId(null)} />
        </Suspense>
      )}

      <div
        className="project-switcher"
        onMouseDown={startWindowDrag}
        onClick={() => {
          setShowSettings(false);
          closeHeaderMenu(ADD_MENU_ID);
        }}
        // Suppress the webview's default Reload/Inspect menu over the bar so a
        // right-click only ever surfaces our own pill context menu.
        onContextMenu={(e) => e.preventDefault()}
      >
        {/* No leading divider: this strip opens the whole bar — its box chip
            (the Tabtivity logo) is the leftmost thing in the window — so there is
            nothing on its left to divide it from. */}
        <div
          // A slice tints the whole strip in its box's colour (static tint, see
          // `.project-pills-region.is-sliced`), so "I am looking at a box" reads
          // across the row, not only on the one pill.
          className={`project-pills-region${currentBox || sliceTag ? " is-sliced" : ""}`}
          style={
            currentBox || sliceTag
              ? ({
                  "--slice-color": currentBox ? boxColor(currentBox) : categoryColor(sliceTag ?? ""),
                } as CSSProperties)
              : undefined
          }
        >
          {/* The row's leading segment: ONE chip for every scope that is not a
              project pill — the root terminal and the boxes. It sits outside .project-pills-scroll, which is what pins
              it: the pills scroll past underneath and this never leaves the
              left edge, because the head of the row is what answers "where am
              I". Root used to be a pinned pill of its own here; it was spending
              permanent header width on a destination reached by name rather
              than by pointing, so it moved into the chip's
              dropdown (see BoxScopeChip) and the strip got the space back.
              Everything reads its state off `scope`, like every pill beside it
              — activeId would keep a pill lit while a box is open. */}
          <BoxScopeChip
            boxes={boxes}
            selectedId={boxFilter}
            onSelect={(id) => void selectBox(id)}
            onEnter={(id) => void enterBox(id).catch(() => {})}
            onLeave={() => void leaveBox()}
            widthTier={widthTier}
            onRename={(boxId, name) => void renameBox(boxId, name).catch(toastFailure)}
            // "Dissolve box…" on the pill asks the same question the editor's
            // Dissolve does — and says the same thing about what survives
            // (folder, agent docs, members). Dissolving the box you are in
            // leaves it first, or the scope would stay `box:<id>` of a box that
            // is gone.
            onDissolve={(boxId) => {
              const target = boxes.find((b) => b.id === boxId);
              if (!target) return;
              void confirmAction(dissolveBoxSpec(t, target.name, target.folder)).then(async (ok) => {
                if (!ok) return;
                try {
                  await dissolveBox(boxId);
                } catch (error) {
                  toastFailure(error);
                }
              });
            }}
            onExport={setExportBoxId}
            active={!!boxFilter && scope === `${BOX_SCOPE_PREFIX}${boxFilter}`}
            rootActive={scope === ROOT_SCOPE}
            onSelectRoot={selectRoot}
            // Steering station 1 is the ring's root (`null`) head, which
            // `stationById` cannot carry precisely because it has no id.
            rootStation={steeringOnProjects ? 1 : undefined}
            hidden={
              currentBox
                ? undefined
                : {
                    projects: barHiddenSplit.own,
                    byBox: barHiddenSplit.groups,
                    others: barHiddenSplit.others,
                    aliveProjectIds,
                    aliveBoxIds,
                    onOpen: (id) => void setActive(id),
                  }
            }
          />
          {/* Hairline between the fixed leading segment (★ · ⬡) and the
              scrolling project strip, so the two zones read as two zones. */}
          {/* The pending-proposals count used to stand here as a second copy of
              the console's own badge. Tabtivity's tools and what they propose are
              the root console's subject, so both live there and only there
              (RootOverlay's ⚿ chip and the ✓ button beside it); the project bar
              keeps its width for the projects. */}
          <TagFilterPill />
          <div className="pills-lead-sep" aria-hidden />
          <div
            className="project-pills-scroll"
            ref={pillsScrollRef}
            // Pressing the bare strip (no pill under the cursor) drags the
            // window; pills/boxes are nested so their press is left untouched.
            onMouseDown={startWindowDrag}
          >
            {!projectsLoaded && <SkeletonRows count={3} className="project-pills-skeleton" />}
            {projectsLoaded && currentBox && !sliceTag && visibleProjects.length === 0 && (
              <BoxEmptyLine boxId={currentBox.id} className="box-empty-strip" />
            )}
            {visibleProjects.map((project) => {
              const isCurrentBoxMember = currentBoxMemberIds.has(project.id);
              // The swatches a member pill wears: one per box it is in, in the
              // box's own colour. Inside a slice every pill is a member of the
              // box being looked at, so only that box is worth a swatch there.
              const boxTags = (currentBox
                ? isCurrentBoxMember
                  ? [currentBox]
                  : []
                : (membership.get(project.id) ?? [])
                    .map((boxId) => boxes.find((b) => b.id === boxId))
                    .filter((b): b is ProjectBox => !!b)
              ).map((b) => ({ id: b.id, name: b.name, color: boxColor(b) }));
              return (
                <ProjectPill
                  key={project.id}
                  project={project}
                  active={scope === project.id}
                  onClick={() => {
                    // A plain activation click clears the multi-selection (3b).
                    usePillSelectionStore.getState().clear();
                    void setActive(project.id);
                  }}
                  onClose={currentBox
                    ? isCurrentBoxMember
                      ? () => removeMemberWithUndo(project, currentBox)
                      : undefined
                    : () => deactivateProject(project.id)}
                  closeTitle={currentBox && isCurrentBoxMember
                    ? t("projectSwitcher.removeFromBox", {
                        name: project.name,
                        box: currentBox.name,
                      })
                    : undefined}
                  onReorder={(fromId, toId) =>
                    currentBox ? reorderInBox(currentBox, fromId, toId) : void reorderProjects(fromId, toId)
                  }
                  onGroup={(fromId, toId) => void groupProjects(fromId, toId)}
                  onAssignToBox={(boxId) => void addToBox(project.id, boxId)}
                  boxTags={boxTags}
                  isDragged={pillDrag?.id === project.id}
                  dragDx={pillDrag?.id === project.id ? pillDrag.dx : undefined}
                  shiftPx={pillShifts.get(project.id)}
                  groupHintActive={pillDrag?.groupTargetId === project.id}
                  station={stationById?.get(project.id)}
                  folded={folded.has(project.id)}
                  barHidden={barHidden.projects.has(project.id)}
                  onToggleBarHidden={(hide) => void setProjectBarHidden(project.id, hide, aliveProjectIds)}
                  solo={barHidden.solo}
                  // "Hide other projects" from any pill keeps THAT one: it
                  // switches there first, since hide mode keeps the scope's.
                  onToggleSolo={
                    currentBox
                      ? undefined
                      : () => {
                          if (!barHidden.solo && project.id !== scope) void setActive(project.id);
                          void setBarSolo(!barHidden.solo);
                        }
                  }
                />
              );
            })}
            <PillOverflow ref={overflowBtnRef} projects={foldedProjects} onOpen={(id) => void setActive(id)} />
          </div>
        </div>
        <div className="project-switcher-separator" />

        <div
          className="project-switcher-add-wrap"
          ref={addMenu.ref}
          onKeyDown={addMenu.onKeyDown}
          onBlur={addMenu.onBlur}
          onClick={(e) => e.stopPropagation()}
          onMouseEnter={revealAddMenu}
          onMouseLeave={addMenu.scheduleClose}
        >
          <button
            type="button"
            className="project-switcher-add-btn"
            aria-label={t("projectSwitcher.addOrImport")}
            data-hint-anchor="add-project"
            title={t("projectSwitcher.addOrImport")}
            // Hover-opened, like its sibling header menus (SettingsMenu,
            // LocalModelMenu, VpnIndicator). Click reveals rather than toggling: a
            // click also fires mouseenter, so a toggle here would open on enter and
            // immediately shut.
            onClick={revealAddMenu}
            aria-haspopup="menu"
            aria-expanded={showAddMenu}
          >
            +
          </button>
          {showAddMenu && (
            <div className={`project-switcher-add-menu${currentBox ? " box-membership" : ""}`}>
              {/* Inside a box the menu keeps every project action (user decision
                  2026-11-16): it used to be the member list alone, which left New
                  project, Import and the rest unreachable until the box was left.
                  The members lead as a group — the one shared checklist, closed
                  projects included, staying open across toggles. */}
              {currentBox && (
                <>
                  <div className="context-menu-group">
                    <div className="context-menu-group-label project-switcher-box-add-title">
                      {t("projectSwitcher.addProjectsToBox")} <UntestedTag id="projectSwitcher.addProjectsToBox" />
                    </div>
                    <BoxMemberChecklist box={currentBox} />
                  </div>
                  <hr />
                </>
              )}
              {lantern ? (
                // Lantern: the same entries under what they do.
                <>
                  <div className="context-menu-group-label">{t("projectSwitcher.group.add")}</div>
                  {addNew}
                  {addBox}
                  {addPipeline}
                  <div className="context-menu-group-label">{t("projectSwitcher.group.import")}</div>
                  {addImport}
                  {addClone}
                  {addBundle}
                  <div className="context-menu-group-label">{t("projectSwitcher.group.export")}</div>
                  {addExportSet}
                  <UntestedTag id="lantern.inbox.menus" />
                </>
              ) : (
                <>
                  {addNew}
                  {addImport}
                  {addClone}
                  {addBundle}
                  {addExportSet}
                  {addPipeline}
                  {addBox}
                </>
              )}
            </div>
          )}
        </div>

        {/* Right of the + rather than left of the pills: the box searches the
            projects that are *not* on the strip, so it belongs with the control
            that adds one, not in front of the ones already there. Its popover
            is right-anchored (see .project-search-popover) since it now opens
            near the header's right half. */}
        <ProjectSearch
          projects={projects}
          boxes={boxes}
          onActivateProject={(id) => void setActive(id)}
          onOpenBox={(id) => void selectBox(id)}
        />
      </div>
      {dialogs}
      {quickCreateDialogs}
      <TagDialogsHost />
    </>
  );
}
